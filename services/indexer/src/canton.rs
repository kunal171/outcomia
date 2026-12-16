//! Reads `Outcomia.Profiles:ProfileClaim` contracts from a Canton participant,
//! so a party can prove it controls itself without a message-signing standard.
//! The token is a read-only operator credential; nothing is submitted.
use serde_json::{json, Value};
use std::{env, future::Future, pin::Pin, sync::Arc, time::Duration};

/// Canton settings; all present or Canton sign-in and linking are off.
#[derive(Clone, Debug)]
pub struct CantonConfig {
    /// Ledger JSON API base URL: HTTPS, or HTTP on loopback only.
    pub json_api_url: String,
    pub read_token: String,
    /// Party that observes every claim (the Outcomia operator).
    pub operator: String,
    /// Package id holding `Outcomia.Profiles`.
    pub package_id: String,
    /// Network label stored with linked parties, e.g. `canton:testnet`.
    pub network: String,
}

impl CantonConfig {
    /// Returns: `Ok(None)` when no Canton variable is set. Errors: a partial or
    /// malformed configuration, which must not silently disable checks.
    pub fn from_env() -> Result<Option<Self>, String> {
        let get = |name: &str| env::var(name).ok().filter(|v| !v.trim().is_empty());
        let values = [
            get("CANTON_JSON_API_URL"),
            get("CANTON_READ_TOKEN"),
            get("CANTON_OPERATOR_PARTY"),
            get("CANTON_PROFILES_PACKAGE_ID"),
            get("CANTON_NETWORK"),
        ];
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        let [Some(url), Some(token), Some(operator), Some(package_id), Some(network)] = values
        else {
            return Err("Set all of CANTON_JSON_API_URL, CANTON_READ_TOKEN, CANTON_OPERATOR_PARTY, CANTON_PROFILES_PACKAGE_ID and CANTON_NETWORK, or none".into());
        };
        let config = Self {
            json_api_url: url.trim_end_matches('/').to_owned(),
            read_token: token,
            operator,
            package_id,
            network,
        };
        config.validate()?;
        Ok(Some(config))
    }

    fn validate(&self) -> Result<(), String> {
        let uri = axum::http::Uri::try_from(self.json_api_url.as_str())
            .map_err(|_| "CANTON_JSON_API_URL is not a URL")?;
        let local = matches!(uri.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
        match uri.scheme_str() {
            Some("https") => {}
            Some("http") if local => {}
            _ => return Err("CANTON_JSON_API_URL must be HTTPS (HTTP only on loopback)".into()),
        }
        if !valid_party(&self.operator) {
            return Err("CANTON_OPERATOR_PARTY is not a Canton party id".into());
        }
        if self.package_id.len() != 64 || !self.package_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("CANTON_PROFILES_PACKAGE_ID must be a 64-character package id".into());
        }
        if self.network.len() > 64 || !self.network.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("CANTON_NETWORK must be a short label such as canton:testnet".into());
        }
        Ok(())
    }

    pub fn template_id(&self) -> String {
        format!("{}:Outcomia.Profiles:ProfileClaim", self.package_id)
    }
}

/// `name::fingerprint`: a hint of letters, digits and `-_:` and a hex
/// namespace fingerprint. Checks shape only; the ledger is the authority.
pub fn valid_party(value: &str) -> bool {
    let Some((hint, fingerprint)) = value.rsplit_once("::") else {
        return false;
    };
    value.len() <= 255
        && !hint.is_empty()
        && hint
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
        && (8..=136).contains(&fingerprint.len())
        && fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Opaque Canton contract id: hex, as the ledger issues it.
pub fn valid_contract_id(value: &str) -> bool {
    (66..=512).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClaimPurpose {
    SignIn,
    Link,
}

/// An active claim as the ledger reports it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claim {
    pub operator: String,
    pub party: String,
    pub purpose: ClaimPurpose,
    pub nonce: String,
    pub solana_wallet: Option<String>,
    /// The ledger's creation time (RFC 3339), not a client-supplied value.
    pub created_at: String,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Looks up one active claim by contract id; `None` when it is not active
/// or not a claim. Tests substitute a fixed source.
pub trait ClaimSource: Send + Sync {
    fn claim<'a>(&'a self, contract_id: &'a str) -> BoxFuture<'a, Result<Option<Claim>, String>>;
}

/// Reads claims through the Ledger JSON API v2 as the operator.
pub struct LedgerClaims {
    config: CantonConfig,
    http: reqwest::Client,
}

impl LedgerClaims {
    pub fn new(config: CantonConfig) -> Result<Arc<Self>, String> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Canton HTTP client could not start")?;
        Ok(Arc::new(Self { config, http }))
    }

    /// POSTs `body` and reads at most MAX_RESPONSE_BYTES, counted while the
    /// body streams in, so a large reply is never buffered whole (issue #126).
    /// Returns `Ok(None)` for 404: the ledger does not know the contract.
    async fn post(&self, path: &str, body: Value) -> Result<Option<Value>, String> {
        let url = format!("{}{path}", self.config.json_api_url);
        let mut response = self
            .http
            .post(url)
            .json(&body)
            .bearer_auth(&self.config.read_token)
            .send()
            .await
            .map_err(|_| "Canton ledger is unreachable")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !response.status().is_success() {
            return Err("Canton ledger refused the read".into());
        }
        let too_large = || "Canton ledger response is too large".to_string();
        if response.content_length().is_some_and(|n| n > MAX_RESPONSE_BYTES as u64) {
            return Err(too_large());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "Canton ledger read failed")?
        {
            if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err(too_large());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "Canton ledger returned invalid JSON".into())
    }
}

/// One claim's events are a few KiB; anything near this is not a claim.
const MAX_RESPONSE_BYTES: usize = 64 * 1024;

/// Event filters use the package name. Compare the returned template with the configured package ID.
const PROFILE_CLAIM_FILTER_TEMPLATE: &str = "#outcomia-markets:Outcomia.Profiles:ProfileClaim";

impl ClaimSource for LedgerClaims {
    /// Fetches only `contract_id`'s events, as the operator. The cost does
    /// not grow with the number of claims on the ledger (issue #126).
    fn claim<'a>(&'a self, contract_id: &'a str) -> BoxFuture<'a, Result<Option<Claim>, String>> {
        Box::pin(async move {
            let template = self.config.template_id();
            let body = json!({
                "contractId": contract_id,
                "eventFormat": {
                    "filtersByParty": {
                        (self.config.operator.clone()): {
                            "cumulative": [{
                                "identifierFilter": {
                                    "TemplateFilter": {
                                        "value": { "templateId": PROFILE_CLAIM_FILTER_TEMPLATE, "includeCreatedEventBlob": false }
                                    }
                                }
                            }]
                        }
                    },
                    "verbose": true
                }
            });
            match self.post("/v2/events/events-by-contract-id", body).await? {
                None => Ok(None),
                Some(events) => claim_from_events(&events, &template, contract_id),
            }
        })
    }
}

/// Decodes an events-by-contract-id reply. `None` when the contract was
/// archived (a used or withdrawn claim), never created as seen by the
/// operator, or is not a profile claim. Errors: a malformed claim.
pub fn claim_from_events(
    events: &Value,
    template: &str,
    contract_id: &str,
) -> Result<Option<Claim>, String> {
    if events.get("archived").is_some_and(|a| !a.is_null()) {
        return Ok(None);
    }
    let Some(event) = events
        .get("created")
        .and_then(|c| c.get("createdEvent"))
    else {
        return Ok(None);
    };
    if event.get("contractId").and_then(Value::as_str) != Some(contract_id)
        || event.get("templateId").and_then(Value::as_str) != Some(template)
    {
        return Ok(None);
    }
    let bad = || "Malformed profile claim".to_string();
    let args = event.get("createArgument").ok_or_else(bad)?;
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(bad)
    };
    let purpose = match args.get("purpose").and_then(Value::as_str) {
        Some("ClaimSignIn") => ClaimPurpose::SignIn,
        Some("ClaimLink") => ClaimPurpose::Link,
        _ => return Err(bad()),
    };
    let solana_wallet = match args.get("solanaWallet") {
        None | Some(Value::Null) => None,
        Some(Value::String(w)) => Some(w.clone()),
        Some(_) => return Err(bad()),
    };
    Ok(Some(Claim {
        operator: text("operator")?,
        party: text("party")?,
        purpose,
        nonce: text("nonce")?,
        solana_wallet,
        created_at: event
            .get("createdAt")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(bad)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PARTY: &str =
        "alice::1220aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";

    #[test]
    fn party_and_contract_shapes() {
        assert!(valid_party(PARTY));
        assert!(valid_party("Outcomia-op_1::abcdef0123"));
        for bad in [
            "alice",
            "::1220ab",
            "al ice::1220abcdef",
            "alice::xyz12345",
            "alice::12",
        ] {
            assert!(!valid_party(bad), "{bad}");
        }
        assert!(valid_contract_id(&"00".repeat(40)));
        assert!(!valid_contract_id("00zz"));
    }

    #[test]
    fn decodes_a_claim_looked_up_by_contract_id() {
        let template = format!("{}:Outcomia.Profiles:ProfileClaim", "a".repeat(64));
        let cid = "00".repeat(40);
        let created = |cid: &str, tid: &str, purpose: &str, wallet: Value| {
            json!({"created": {"synchronizerId": "s", "createdEvent": {
                "contractId": cid, "templateId": tid, "createdAt": "2026-11-27T10:00:00Z",
                "createArgument": {"operator": "op::abcdef0123", "party": PARTY, "purpose": purpose,
                  "nonce": "0".repeat(64), "solanaWallet": wallet}}}})
        };
        let wallet = json!("AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL");
        let events = created(&cid, &template, "ClaimLink", wallet.clone());
        let claim = claim_from_events(&events, &template, &cid).unwrap().unwrap();
        assert_eq!(claim.purpose, ClaimPurpose::Link);
        assert_eq!(claim.party, PARTY);
        assert_eq!(
            claim.solana_wallet.as_deref(),
            Some("AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL")
        );
        // A used (archived) claim no longer counts.
        let mut archived = events.clone();
        archived["archived"] = json!({"synchronizerId": "s", "archivedEvent": {"contractId": cid}});
        assert_eq!(claim_from_events(&archived, &template, &cid).unwrap(), None);
        // Another contract id, another template, or nothing created: no claim.
        assert_eq!(claim_from_events(&events, &template, &"22".repeat(40)).unwrap(), None);
        let other = created(&cid, "x:Other:T", "ClaimSignIn", Value::Null);
        assert_eq!(claim_from_events(&other, &template, &cid).unwrap(), None);
        assert_eq!(claim_from_events(&json!({}), &template, &cid).unwrap(), None);
        // A claim with a bad field is an error, not silently skipped.
        let malformed = created(&cid, &template, "Nope", Value::Null);
        assert!(claim_from_events(&malformed, &template, &cid).is_err());
        let bad_wallet = created(&cid, &template, "ClaimSignIn", json!(7));
        assert!(claim_from_events(&bad_wallet, &template, &cid).is_err());
    }

    /// The ledger client asks for one contract id, maps 404 to "no claim",
    /// and stops reading a reply past the size cap even without a length.
    #[tokio::test]
    async fn ledger_lookup_is_by_id_and_bounded() {
        use axum::{body::Body, extract::Json as AxumJson, http::StatusCode, routing::post, Router};
        use std::sync::Mutex;
        let template = format!("{}:Outcomia.Profiles:ProfileClaim", "a".repeat(64));
        let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
        let log = seen.clone();
        let t = template.clone();
        let app = Router::new().route(
            "/v2/events/events-by-contract-id",
            post(move |AxumJson(body): AxumJson<Value>| {
                let log = log.clone();
                let t = t.clone();
                async move {
                    log.lock().unwrap().push(body.clone());
                    let cid = body["contractId"].as_str().unwrap_or_default().to_owned();
                    if cid.starts_with("11") {
                        return (StatusCode::NOT_FOUND, Body::from("{}"));
                    }
                    if cid.starts_with("22") {
                        // 1 MiB in chunks with no Content-Length.
                        let chunks = (0..16).map(|_| Ok::<_, std::io::Error>(vec![b' '; 65536]));
                        return (StatusCode::OK, Body::from_stream(futures_util::stream::iter(chunks)));
                    }
                    let reply = json!({"created": {"synchronizerId": "s", "createdEvent": {
                        "contractId": cid, "templateId": t, "createdAt": "2026-11-27T10:00:00Z",
                        "createArgument": {"operator": "op::abcdef0123", "party": PARTY,
                          "purpose": "ClaimSignIn", "nonce": "0".repeat(64), "solanaWallet": null}}}});
                    (StatusCode::OK, Body::from(reply.to_string()))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let ledger = LedgerClaims::new(CantonConfig {
            json_api_url: format!("http://127.0.0.1:{}", addr.port()),
            read_token: "t".into(),
            operator: "op::abcdef0123".into(),
            package_id: "a".repeat(64),
            network: "canton:testnet".into(),
        })
        .unwrap();
        let found = ledger.claim(&"00".repeat(40)).await.unwrap().unwrap();
        assert_eq!(found.party, PARTY);
        assert_eq!(ledger.claim(&"11".repeat(40)).await.unwrap(), None);
        let err = ledger.claim(&"22".repeat(40)).await.unwrap_err();
        assert!(err.contains("too large"), "{err}");
        // Only the asked-for contract, filtered to the operator and the template.
        let first = seen.lock().unwrap()[0].clone();
        assert_eq!(first["contractId"], "00".repeat(40));
        assert_eq!(
            first["eventFormat"]["filtersByParty"]["op::abcdef0123"]["cumulative"][0]
                ["identifierFilter"]["TemplateFilter"]["value"]["templateId"],
            "#outcomia-markets:Outcomia.Profiles:ProfileClaim"
        );
    }
}
