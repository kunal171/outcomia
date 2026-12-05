//! Rules and evidence documents referenced on chain. The worker keeps a copy
//! whose SHA-256 matches the on-chain hash, so a document stays available if
//! the gateways drop it, and records the Arweave block that includes each
//! `ar://` upload. Only `ar://` references are fetched, from fixed gateways;
//! an HTTPS reference could point the server at any host.
use crate::account_data::idl_versions;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use std::{
    collections::{BTreeSet, HashMap},
    sync::OnceLock,
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Largest copy kept. App uploads are far smaller (evidence is at most 96 KB).
pub const MAX_DOCUMENT_BYTES: usize = 1 << 20;
const GATEWAYS: [&str; 3] = [
    "https://arweave.net",
    "https://turbo-gateway.com",
    "https://ar-io.dev",
];
const ARWEAVE_GRAPHQL: &str = "https://arweave.net/graphql";
/// Field pairs that hold a document reference and its SHA-256, with the kind
/// recorded for them.
const PAIRS: [(&str, &str, &str, &str); 2] = [
    ("rules_uri", "rulesUri", "rulesHash", "rules"),
    ("evidence_uri", "evidenceUri", "evidenceHash", "evidence"),
];

/// A document reference found in a decoded account or instruction.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Reference {
    pub reference: String,
    pub sha256: [u8; 32],
    pub kind: &'static str,
}

/// The transaction ID of an `ar://` reference. An ID is 32 bytes in
/// unpadded base64url: 43 characters, the last of which carries 2 unused
/// bits that must be zero. No upload has any other ID, and arweave.net's
/// GraphQL fails on one.
pub fn arweave_id(reference: &str) -> Option<&str> {
    let id = reference.strip_prefix("ar://")?;
    (id.len() == 43
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && b"AEIMQUYcgkosw048".contains(&id.as_bytes()[42]))
    .then_some(id)
}

/// The starting status: `ar://` documents are fetched, HTTPS ones only
/// recorded, and an `ar://` reference without a valid ID can never resolve.
fn initial_status(reference: &str) -> &'static str {
    match arweave_id(reference) {
        Some(_) => "pending",
        None if reference.starts_with("ar://") => "invalid",
        None => "external",
    }
}

fn hash32(value: &Value) -> Option<[u8; 32]> {
    let items = value.as_array()?;
    let bytes = items
        .iter()
        .map(|b| b.as_u64().and_then(|b| u8::try_from(b).ok()))
        .collect::<Option<Vec<u8>>>()?;
    bytes.try_into().ok()
}

/// Adds every reference in `value`, at any depth, to `found`.
pub fn references(value: &Value, found: &mut Vec<Reference>) {
    match value {
        Value::Object(map) => {
            for (_, uri, hash, kind) in PAIRS {
                let reference = map.get(uri).and_then(Value::as_str);
                let sha256 = map.get(hash).and_then(hash32);
                if let (Some(reference), Some(sha256)) = (reference, sha256) {
                    if !reference.is_empty() && reference.chars().count() <= 200 {
                        found.push(Reference {
                            reference: reference.to_owned(),
                            sha256,
                            kind,
                        });
                    }
                }
            }
            map.values().for_each(|value| references(value, found));
        }
        Value::Array(items) => items.iter().for_each(|value| references(value, found)),
        _ => {}
    }
}

/// Whether an IDL type (or one it contains) has a document reference field.
fn type_carries(idl: &Value, ty: &Value, depth: usize) -> bool {
    if depth > 8 {
        return false;
    }
    match ty {
        Value::Object(map) => match map.get("defined") {
            Some(defined) => {
                let name = defined.get("name").unwrap_or(defined).as_str();
                idl["types"]
                    .as_array()
                    .and_then(|types| types.iter().find(|t| t["name"].as_str() == name))
                    .is_some_and(|t| definition_carries(idl, &t["type"], depth + 1))
            }
            None => map
                .values()
                .any(|inner| type_carries(idl, inner, depth + 1)),
        },
        Value::Array(items) => items
            .iter()
            .any(|inner| type_carries(idl, inner, depth + 1)),
        _ => false,
    }
}

fn fields_carry(idl: &Value, fields: &Value, depth: usize) -> bool {
    fields.as_array().is_some_and(|fields| {
        fields.iter().any(|field| {
            field["name"]
                .as_str()
                .is_some_and(|name| PAIRS.iter().any(|pair| pair.0 == name))
                || type_carries(idl, field.get("type").unwrap_or(field), depth)
        })
    })
}

fn definition_carries(idl: &Value, definition: &Value, depth: usize) -> bool {
    fields_carry(idl, &definition["fields"], depth)
        || definition["variants"].as_array().is_some_and(|variants| {
            variants
                .iter()
                .any(|v| fields_carry(idl, &v["fields"], depth))
        })
}

/// Account types and instruction names, across every known IDL, whose
/// decoded JSON can hold a document reference.
pub fn sources() -> &'static (Vec<String>, Vec<String>) {
    static SOURCES: OnceLock<(Vec<String>, Vec<String>)> = OnceLock::new();
    SOURCES.get_or_init(|| {
        let (mut accounts, mut instructions) = (BTreeSet::new(), BTreeSet::new());
        for idl in idl_versions() {
            for account in idl["accounts"].as_array().into_iter().flatten() {
                let name = account["name"].as_str().unwrap_or_default();
                let defined = json!({ "defined": { "name": name } });
                if type_carries(idl, &defined, 0) {
                    accounts.insert(name.to_owned());
                }
            }
            for instruction in idl["instructions"].as_array().into_iter().flatten() {
                if fields_carry(idl, &instruction["args"], 0) {
                    instructions.insert(instruction["name"].as_str().unwrap_or_default().into());
                }
            }
        }
        (
            accounts.into_iter().collect(),
            instructions.into_iter().collect(),
        )
    })
}

/// Records references from finalized accounts and from every indexed
/// instruction, so a proposal replaced later is still archived.
pub async fn discover(pool: &PgPool) -> Result<u64> {
    let (accounts, instructions) = sources();
    let mut found = Vec::new();
    let rows = sqlx::query(
        "SELECT data FROM indexed_accounts WHERE commitment='finalized' AND account_type=ANY($1) AND NOT deleted",
    )
    .bind(accounts)
    .fetch_all(pool)
    .await?;
    for row in rows {
        references(&row.get::<Value, _>("data"), &mut found);
    }
    let rows =
        sqlx::query("SELECT arguments FROM decoded_instructions WHERE instruction_name=ANY($1)")
            .bind(instructions)
            .fetch_all(pool)
            .await?;
    for row in rows {
        references(&row.get::<Value, _>("arguments"), &mut found);
    }
    found.sort();
    found.dedup_by(|a, b| a.reference == b.reference && a.sha256 == b.sha256);
    let statuses: Vec<&str> = found.iter().map(|r| initial_status(&r.reference)).collect();
    let added = sqlx::query(
        "INSERT INTO archived_documents(reference,sha256,kind,status) \
         SELECT * FROM UNNEST($1::text[],$2::bytea[],$3::text[],$4::text[]) ON CONFLICT DO NOTHING",
    )
    .bind(
        found
            .iter()
            .map(|r| r.reference.as_str())
            .collect::<Vec<_>>(),
    )
    .bind(found.iter().map(|r| r.sha256.to_vec()).collect::<Vec<_>>())
    .bind(found.iter().map(|r| r.kind).collect::<Vec<_>>())
    .bind(statuses)
    .execute(pool)
    .await?
    .rows_affected();
    Ok(added)
}

#[derive(Debug, PartialEq)]
pub enum Read {
    Verified(Vec<u8>),
    /// Every copy that loaded had other bytes.
    Mismatch,
    TooLarge,
    Unreachable,
}

enum Body {
    Bytes(Vec<u8>),
    TooLarge,
    Failed,
}

/// Where documents are read and inclusion is checked.
pub struct Archive {
    client: reqwest::Client,
    gateways: Vec<String>,
    graphql: String,
}

impl Archive {
    pub fn new() -> Result<Self> {
        Self::with(
            GATEWAYS.map(String::from).to_vec(),
            ARWEAVE_GRAPHQL.to_owned(),
        )
    }

    pub fn with(gateways: Vec<String>, graphql: String) -> Result<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            // `/raw/<id>` serves the bytes directly; a redirect is a failure.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("outcomia-indexer")
            .build()?;
        Ok(Self {
            client,
            gateways,
            graphql,
        })
    }

    async fn body(&self, url: &str) -> Body {
        let Ok(mut response) = self.client.get(url).send().await else {
            return Body::Failed;
        };
        if !response.status().is_success() {
            return Body::Failed;
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_DOCUMENT_BYTES as u64)
        {
            return Body::TooLarge;
        }
        let mut bytes = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) if bytes.len() + chunk.len() > MAX_DOCUMENT_BYTES => {
                    return Body::TooLarge
                }
                Ok(Some(chunk)) => bytes.extend_from_slice(&chunk),
                Ok(None) => return Body::Bytes(bytes),
                Err(_) => return Body::Failed,
            }
        }
    }

    /// Tries each gateway and stops at the first copy matching `sha256`.
    pub async fn read(&self, id: &str, sha256: &[u8]) -> Read {
        let mut result = Read::Unreachable;
        for gateway in &self.gateways {
            match self.body(&format!("{gateway}/raw/{id}")).await {
                Body::Bytes(bytes) if Sha256::digest(&bytes).as_slice() == sha256 => {
                    return Read::Verified(bytes)
                }
                Body::Bytes(_) => result = Read::Mismatch,
                Body::TooLarge if result != Read::Mismatch => result = Read::TooLarge,
                Body::TooLarge | Body::Failed => {}
            }
        }
        result
    }

    /// Block height and time of each ID already included in a block, or
    /// `None` when Arweave rejects the query. One ID it can't resolve makes
    /// it reject the whole batch.
    pub async fn blocks(&self, ids: &[&str]) -> Result<Option<HashMap<String, (i64, i64)>>> {
        let body = json!({
            "query": "query($ids:[ID!]){transactions(ids:$ids,first:100){edges{node{id block{height timestamp}}}}}",
            "variables": { "ids": ids },
        });
        let response: Value = self
            .client
            .post(&self.graphql)
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(parse_blocks(&response))
    }
}

pub fn parse_blocks(response: &Value) -> Option<HashMap<String, (i64, i64)>> {
    if response
        .get("errors")
        .is_some_and(|errors| !errors.is_null())
    {
        return None;
    }
    let edges = response["data"]["transactions"]["edges"].as_array()?;
    Some(
        edges
            .iter()
            .filter_map(|edge| {
                let node = &edge["node"];
                Some((
                    node["id"].as_str()?.to_owned(),
                    (
                        node["block"]["height"].as_i64()?,
                        node["block"]["timestamp"].as_i64()?,
                    ),
                ))
            })
            .collect(),
    )
}

/// Reads documents that are due and stores verified copies. A failed read is
/// retried with backoff, up to once a day.
pub async fn fetch_due(pool: &PgPool, archive: &Archive) -> Result<usize> {
    let rows = sqlx::query(
        "SELECT reference,sha256 FROM archived_documents \
         WHERE status IN ('pending','mismatch','unreachable') AND next_attempt_at<=NOW() \
         ORDER BY next_attempt_at LIMIT 10",
    )
    .fetch_all(pool)
    .await?;
    let count = rows.len();
    for row in rows {
        let reference: String = row.get("reference");
        let sha256: Vec<u8> = row.get("sha256");
        let Some(id) = arweave_id(&reference) else {
            sqlx::query("UPDATE archived_documents SET status=$3 WHERE reference=$1 AND sha256=$2")
                .bind(&reference)
                .bind(&sha256)
                .bind(initial_status(&reference))
                .execute(pool)
                .await?;
            continue;
        };
        let (status, content) = match archive.read(id, &sha256).await {
            Read::Verified(bytes) => ("stored", Some(bytes)),
            Read::Mismatch => ("mismatch", None),
            Read::TooLarge => ("too_large", None),
            Read::Unreachable => ("unreachable", None),
        };
        sqlx::query(
            "UPDATE archived_documents SET status=$3,content=$4,fetched_at=NOW(),attempts=attempts+1, \
             next_attempt_at=NOW()+LEAST(INTERVAL '1 minute'*POWER(2,LEAST(attempts,11)),INTERVAL '1 day') \
             WHERE reference=$1 AND sha256=$2",
        )
        .bind(&reference)
        .bind(&sha256)
        .bind(status)
        .bind(content)
        .execute(pool)
        .await?;
    }
    Ok(count)
}

/// Asks Arweave which `ar://` documents are in a block. Each is checked at
/// most every 10 minutes until it is.
pub async fn confirm(pool: &PgPool, archive: &Archive) -> Result<usize> {
    let references: Vec<String> = sqlx::query_scalar(
        "SELECT reference FROM archived_documents \
         WHERE block_height IS NULL AND reference LIKE 'ar://%' AND status<>'invalid' \
         AND (checked_at IS NULL OR checked_at<NOW()-INTERVAL '10 minutes') \
         GROUP BY reference ORDER BY MIN(checked_at) NULLS FIRST LIMIT 50",
    )
    .fetch_all(pool)
    .await?;
    if references.is_empty() {
        return Ok(0);
    }
    let ids: Vec<&str> = references.iter().filter_map(|r| arweave_id(r)).collect();
    let mut blocks = HashMap::new();
    if !ids.is_empty() {
        match archive.blocks(&ids).await? {
            Some(found) => blocks = found,
            // A rejected batch: ask for each ID alone, so one bad ID can't
            // hide the rest. An ID rejected on its own counts as not in a
            // block yet. Network and HTTP failures still stop the pass.
            None => {
                for id in &ids {
                    blocks.extend(archive.blocks(&[id]).await?.unwrap_or_default());
                }
            }
        }
    }
    let (mut heights, mut times) = (Vec::new(), Vec::new());
    for reference in &references {
        let block = arweave_id(reference).and_then(|id| blocks.get(id));
        heights.push(block.map(|b| b.0));
        times.push(block.map(|b| b.1));
    }
    sqlx::query(
        "UPDATE archived_documents d SET block_height=b.height,block_time=to_timestamp(b.time),checked_at=NOW() \
         FROM UNNEST($1::text[],$2::int8[],$3::int8[]) AS b(reference,height,time) WHERE d.reference=b.reference",
    )
    .bind(&references)
    .bind(heights)
    .bind(times)
    .execute(pool)
    .await?;
    Ok(blocks.len())
}

/// Logs, once each, documents still without a verified copy or (for `ar://`)
/// still outside a block a day after they were first seen.
pub async fn warn_overdue(pool: &PgPool) -> Result<Vec<String>> {
    let rows = sqlx::query(
        "UPDATE archived_documents SET warned_at=NOW() \
         WHERE warned_at IS NULL AND first_seen<NOW()-INTERVAL '24 hours' \
         AND (status NOT IN ('stored','external') OR (block_height IS NULL AND reference LIKE 'ar://%')) \
         RETURNING reference,kind,status,block_height IS NOT NULL AS in_block",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let message = format!(
                "WARN {} document {} after 24h: status={}, in an Arweave block={}",
                row.get::<String, _>("kind"),
                row.get::<String, _>("reference"),
                row.get::<String, _>("status"),
                row.get::<bool, _>("in_block"),
            );
            eprintln!("{message}");
            message
        })
        .collect())
}

/// Runs discovery every five minutes and the other passes every minute.
/// Arweave or gateway outages are logged and retried; they never stop
/// indexing.
pub async fn run(pool: PgPool) {
    let archive = match Archive::new() {
        Ok(archive) => archive,
        Err(error) => {
            eprintln!("Document archive unavailable: {error}");
            return;
        }
    };
    for round in 0u64.. {
        if round % 5 == 0 {
            match discover(&pool).await {
                Ok(0) => {}
                Ok(added) => println!("Document archive: {added} new references"),
                Err(error) => eprintln!("Document discovery failed: {error}"),
            }
        }
        if let Err(error) = fetch_due(&pool, &archive).await {
            eprintln!("Document fetch failed: {error}");
        }
        if let Err(error) = confirm(&pool, &archive).await {
            eprintln!("Arweave inclusion check failed: {error}");
        }
        if let Err(error) = warn_overdue(&pool).await {
            eprintln!("Document warning check failed: {error}");
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[cfg(test)]
mod tests;
