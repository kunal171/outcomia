//! Rules and evidence documents referenced on chain, with the state of the
//! indexer's copy and of their Arweave inclusion.
use crate::api::ApiState;
use async_graphql::{Context, Object, SimpleObject};
use sqlx::Row;

#[derive(SimpleObject)]
pub struct ArchivedDocument {
    /// `ar://<id>` or an HTTPS URL, as recorded on chain.
    pub reference: String,
    /// The on-chain SHA-256, in hex.
    pub sha256: String,
    /// `rules` or `evidence`.
    pub kind: String,
    /// `pending`, `stored` (a matching copy is kept), `mismatch`,
    /// `unreachable`, `too_large`, `external` (HTTPS; not fetched), or
    /// `invalid` (an `ar://` reference no upload can have).
    pub status: String,
    /// Bytes of the stored copy.
    pub size: Option<i32>,
    pub first_seen: String,
    pub fetched_at: Option<String>,
    /// Arweave block that includes the upload, once it does.
    pub block_height: Option<String>,
    pub block_time: Option<String>,
}

const DOCUMENTS: &str = r#"
SELECT reference, encode(sha256, 'hex') AS sha256, kind, status,
       octet_length(content) AS size,
       to_char(first_seen AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_seen,
       to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS fetched_at,
       block_height::text AS block_height,
       to_char(block_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS block_time
FROM archived_documents
WHERE NOT $1 OR status NOT IN ('stored', 'external')
   OR (block_height IS NULL AND reference LIKE 'ar://%')
ORDER BY first_seen DESC, reference
LIMIT $2"#;

#[derive(Default)]
pub struct DocumentsQuery;
#[Object]
impl DocumentsQuery {
    /// Newest first. With `problems`, only documents without a stored copy
    /// or, for `ar://`, not yet in an Arweave block.
    #[graphql(complexity = "100")]
    async fn archived_documents(
        &self,
        ctx: &Context<'_>,
        #[graphql(default)] problems: bool,
        #[graphql(default = 50)] first: i32,
    ) -> async_graphql::Result<Vec<ArchivedDocument>> {
        if !(1..=200).contains(&first) {
            return Err("first must be between 1 and 200".into());
        }
        let rows = sqlx::query(DOCUMENTS)
            .bind(problems)
            .bind(i64::from(first))
            .fetch_all(&ctx.data::<ApiState>()?.pool)
            .await?;
        Ok(rows
            .into_iter()
            .map(|row| ArchivedDocument {
                reference: row.get("reference"),
                sha256: row.get("sha256"),
                kind: row.get("kind"),
                status: row.get("status"),
                size: row.get("size"),
                first_seen: row.get("first_seen"),
                fetched_at: row.get("fetched_at"),
                block_height: row.get("block_height"),
                block_time: row.get("block_time"),
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Changes, Mutation, Query};
    use crate::api::ApiState;
    use async_graphql::Schema;
    use sqlx::PgPool;
    use tokio::sync::broadcast;

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn problems_lists_documents_without_a_copy_or_a_block(pool: PgPool) {
        let id = |name: &str| format!("ar://{name:A<43}");
        for (reference, status, content, height) in [
            (id("done"), "stored", Some(&b"x"[..]), Some(7i64)),
            (id("unconfirmed"), "stored", Some(&b"y"[..]), None),
            (id("missing"), "unreachable", None, None),
            ("https://e.com/x".to_owned(), "external", None, None),
        ] {
            sqlx::query("INSERT INTO archived_documents(reference,sha256,kind,status,content,block_height) VALUES($1,$2,'rules',$3,$4,$5)")
                .bind(reference).bind(vec![1u8; 32]).bind(status).bind(content).bind(height)
                .execute(&pool).await.unwrap();
        }
        let (revisions, _) = broadcast::channel(4);
        let schema = Schema::build(Query::default(), Mutation::default(), Changes)
            .data(ApiState {
                pool: pool.clone(),
                heavy: pool,
                revisions,
            })
            .finish();
        let listed = |query: &'static str| {
            let schema = schema.clone();
            async move {
                let response = schema.execute(query).await;
                assert!(response.errors.is_empty(), "{:?}", response.errors);
                let json = response.data.into_json().unwrap();
                let mut references: Vec<String> = json["archivedDocuments"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|d| d["reference"].as_str().unwrap().to_owned())
                    .collect();
                references.sort();
                references
            }
        };
        assert_eq!(
            listed("{archivedDocuments(problems:true){reference status size blockHeight}}").await,
            [id("missing"), id("unconfirmed")]
        );
        assert_eq!(listed("{archivedDocuments{reference}}").await.len(), 4);
        assert!(!schema
            .execute("{archivedDocuments(first:201){reference}}")
            .await
            .errors
            .is_empty());
    }
}
