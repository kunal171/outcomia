//! Batch account reads: markets with their metadata, and shared order books.
//! Fixture addresses are short lowercase names where ordering matters, so the
//! paging order does not depend on the database collation.
use super::*;
use serde_json::{json, Value};

const STALE: &str = "Account index is warming or stale";
const FIELDS: &str = "address accountType data rawBase64 lamports slot revision";
const SYNC: &str = "commitment slot revision ready observedAt error";

fn key(byte: u8) -> String {
    bs58::encode([byte; 32]).into_string()
}

fn schema(pool: &PgPool) -> AppSchema {
    let (revisions, _) = broadcast::channel(4);
    Schema::build(Query::default(), Mutation::default(), Changes)
        .data(ApiState {
            pool: pool.clone(),
            heavy: pool.clone(),
            revisions,
        })
        .limit_depth(8)
        .limit_complexity(2500)
        .finish()
}

/// For requests refused before any query runs, so no database is needed.
fn offline_schema() -> AppSchema {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgres://localhost/none")
        .unwrap();
    schema(&pool)
}

fn messages(response: &async_graphql::Response) -> Vec<String> {
    response.errors.iter().map(|e| e.message.clone()).collect()
}

async fn data(schema: &AppSchema, query: &str) -> Value {
    let response = schema.execute(query).await;
    assert!(response.errors.is_empty(), "{:?}", response.errors);
    response.data.into_json().unwrap()
}

async fn insert(pool: &PgPool, address: &str, account_type: &str, data: Value) {
    sqlx::query(
        "INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision) \
         VALUES('confirmed',$1,$2,$3,'',1,5,1)",
    )
    .bind(address)
    .bind(account_type)
    .bind(data)
    .execute(pool)
    .await
    .unwrap();
}

async fn set_sync(pool: &PgPool, ready: bool, held: &str) {
    sqlx::query(
        "UPDATE account_sync SET slot=5,revision=1,observed_at=NOW(),ready=$1,held=$2::text[] \
         WHERE commitment='confirmed'",
    )
    .bind(ready)
    .bind(held)
    .execute(pool)
    .await
    .unwrap();
}

async fn seed_markets(pool: &PgPool) {
    set_sync(pool, true, "{}").await;
    insert(
        pool,
        "mkta",
        "PredictionMarket",
        json!({"metadata": "meta1"}),
    )
    .await;
    insert(
        pool,
        "mktb",
        "MultiOutcomeMarket",
        json!({"metadata": "meta3"}),
    )
    .await;
    insert(
        pool,
        "mktc",
        "PredictionMarket",
        json!({"metadata": "meta2"}),
    )
    .await;
    insert(pool, "mktd", "PredictionMarket", json!({"closeTs": "5"})).await;
    insert(
        pool,
        "meta1",
        "MarketMetadata",
        json!({"market": "mkta", "displayName": "Will it rain?"}),
    )
    .await;
    insert(pool, "meta2", "MarketMetadata", json!({"market": "mktc"})).await;
    insert(pool, "meta3", "MarketMetadata", json!({"market": "mktb"})).await;
    sqlx::query("UPDATE indexed_accounts SET deleted=TRUE WHERE address='meta2'")
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn market_pages_accept_only_market_accounts() {
    let schema = offline_schema();
    for account_type in ["AssetBalance", "MarketMetadata", "Market"] {
        let response = schema
            .execute(format!(
                "{{marketsWithMetadata(accountType:\"{account_type}\"){{hasNextPage}}}}"
            ))
            .await;
        assert_eq!(
            messages(&response),
            ["Unsupported market account type"],
            "{account_type}"
        );
    }
}

#[tokio::test]
async fn book_addresses_must_be_32_byte_base58_keys() {
    let schema = offline_schema();
    let short = bs58::encode([7_u8; 31]).into_string();
    let long = "1".repeat(65);
    for book in ["0OIl", short.as_str(), long.as_str()] {
        let response = schema
            .execute(format!(
                "{{sharedBookSnapshot(book:\"{book}\"){{sync{{ready}}}}}}"
            ))
            .await;
        assert_eq!(messages(&response), ["Invalid book address"], "{book}");
    }
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn markets_page_with_their_metadata_in_address_order(pool: PgPool) {
    seed_markets(&pool).await;
    let schema = schema(&pool);
    let first = data(
        &schema,
        "{marketsWithMetadata(accountType:\"PredictionMarket\",first:2){\
         nodes{market{address accountType} metadata{address data}} hasNextPage endCursor}}",
    )
    .await;
    let page = &first["marketsWithMetadata"];
    assert_eq!(page["nodes"][0]["market"]["address"], "mkta");
    assert_eq!(
        page["nodes"][0]["market"]["accountType"],
        "PredictionMarket"
    );
    assert_eq!(page["nodes"][0]["metadata"]["address"], "meta1");
    assert_eq!(
        page["nodes"][0]["metadata"]["data"]["displayName"],
        "Will it rain?"
    );
    // Its metadata row is deleted, so it reads as absent.
    assert_eq!(page["nodes"][1]["market"]["address"], "mktc");
    assert!(page["nodes"][1]["metadata"].is_null());
    assert_eq!(page["hasNextPage"], true);
    assert_eq!(page["endCursor"], "mktc");

    let next = data(
        &schema,
        "{marketsWithMetadata(accountType:\"PredictionMarket\",first:2,after:\"mktc\"){\
         nodes{market{address} metadata{address}} hasNextPage endCursor}}",
    )
    .await;
    let page = &next["marketsWithMetadata"];
    assert_eq!(page["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(page["nodes"][0]["market"]["address"], "mktd");
    // A market with no metadata field at all also reads as absent.
    assert!(page["nodes"][0]["metadata"].is_null());
    assert_eq!(page["hasNextPage"], false);
    assert_eq!(page["endCursor"], "mktd");

    let multi = data(
        &schema,
        "{marketsWithMetadata(accountType:\"MultiOutcomeMarket\"){\
         nodes{market{address} metadata{address}}}}",
    )
    .await;
    let nodes = &multi["marketsWithMetadata"]["nodes"];
    assert_eq!(nodes.as_array().unwrap().len(), 1);
    assert_eq!(nodes[0]["market"]["address"], "mktb");
    assert_eq!(nodes[0]["metadata"]["address"], "meta3");
}

/// Whether a response was refused as stale. Any other error fails the test.
fn refused_as_stale(response: &async_graphql::Response) -> bool {
    let errors = messages(response);
    assert!(errors.is_empty() || errors == [STALE], "{errors:?}");
    !errors.is_empty()
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn market_and_book_reads_refuse_warming_or_held_types(pool: PgPool) {
    seed_markets(&pool).await;
    let book = key(50);
    insert(&pool, &book, "SharedBook", json!({"market": "mkta"})).await;
    let schema = schema(&pool);
    let markets = "{marketsWithMetadata(accountType:\"PredictionMarket\"){nodes{market{address}}}}";
    let snapshot = format!("{{sharedBookSnapshot(book:\"{book}\"){{book{{address}}}}}}");
    // (ready, held, the market list is refused, the book snapshot is refused)
    let cases = [
        (false, "{}", true, true),
        (true, "{}", false, false),
        (true, "{MarketMetadata}", true, false),
        (true, "{PredictionMarket}", true, false),
        (true, "{SharedPriceLevel}", false, true),
    ];
    for (ready, held, markets_refused, book_refused) in cases {
        set_sync(&pool, ready, held).await;
        let context = format!("ready={ready} held={held}");
        let market_response = schema.execute(markets).await;
        let book_response = schema.execute(snapshot.as_str()).await;
        assert_eq!(
            refused_as_stale(&market_response),
            markets_refused,
            "markets {context}"
        );
        assert_eq!(
            refused_as_stale(&book_response),
            book_refused,
            "book {context}"
        );
    }
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn book_snapshot_holds_only_its_own_orders_and_levels(pool: PgPool) {
    set_sync(&pool, true, "{}").await;
    let (book, other) = (key(50), key(51));
    insert(&pool, &book, "SharedBook", json!({"market": "mkta"})).await;
    insert(
        &pool,
        "ord1",
        "SharedOrder",
        json!({"book": book, "orderId": "1"}),
    )
    .await;
    insert(
        &pool,
        "ord2",
        "SharedOrder",
        json!({"book": book, "orderId": "2"}),
    )
    .await;
    insert(
        &pool,
        "ord3",
        "SharedOrder",
        json!({"book": other, "orderId": "3"}),
    )
    .await;
    insert(&pool, "lvl1", "SharedPriceLevel", json!({"book": book})).await;
    insert(&pool, "lvl2", "SharedPriceLevel", json!({"book": other})).await;
    let schema = schema(&pool);

    let snapshot = data(
        &schema,
        &format!(
            "{{sharedBookSnapshot(book:\"{book}\"){{book{{address accountType}} \
             orders{{address}} levels{{address}} sync{{ready}}}}}}"
        ),
    )
    .await;
    let snapshot = &snapshot["sharedBookSnapshot"];
    assert_eq!(snapshot["book"]["address"], book.as_str());
    assert_eq!(snapshot["book"]["accountType"], "SharedBook");
    let addresses = |list: &Value| -> Vec<String> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|node| node["address"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(addresses(&snapshot["orders"]), ["ord1", "ord2"]);
    assert_eq!(addresses(&snapshot["levels"]), ["lvl1"]);
    assert_eq!(snapshot["sync"]["ready"], true);

    // An address with nothing under it is not an error: null and empty lists.
    let unknown = data(
        &schema,
        &format!(
            "{{sharedBookSnapshot(book:\"{}\"){{book{{address}} orders{{address}} levels{{address}}}}}}",
            key(99)
        ),
    )
    .await;
    let unknown = &unknown["sharedBookSnapshot"];
    assert!(unknown["book"].is_null());
    assert_eq!(unknown["orders"], json!([]));
    assert_eq!(unknown["levels"], json!([]));
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn book_lists_are_capped_and_refuse_instead_of_truncating(pool: PgPool) {
    set_sync(&pool, true, "{}").await;
    let book = key(53);
    sqlx::query(
        "INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision) \
         SELECT 'confirmed','bulk'||lpad(g::text,4,'0'),'SharedOrder',jsonb_build_object('book',$1::text),'',0,5,1 \
         FROM generate_series(1,2001) g",
    )
    .bind(&book)
    .execute(&pool)
    .await
    .unwrap();
    let schema = schema(&pool);
    let query = format!("{{sharedBookSnapshot(book:\"{book}\"){{orders{{address}}}}}}");
    let refused = schema.execute(query.as_str()).await;
    assert_eq!(
        messages(&refused),
        ["Book too large; use paginated accounts"]
    );

    sqlx::query("DELETE FROM indexed_accounts WHERE address='bulk2001'")
        .execute(&pool)
        .await
        .unwrap();
    let full = data(&schema, &query).await;
    assert_eq!(
        full["sharedBookSnapshot"]["orders"]
            .as_array()
            .unwrap()
            .len(),
        2000
    );
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn full_selections_stay_within_the_complexity_limit(pool: PgPool) {
    seed_markets(&pool).await;
    let book = key(50);
    insert(&pool, &book, "SharedBook", json!({"market": "mkta"})).await;
    let schema = schema(&pool);
    let markets = format!(
        "{{marketsWithMetadata(accountType:\"PredictionMarket\"){{\
         nodes{{market{{{FIELDS}}} metadata{{{FIELDS}}}}} sync{{{SYNC}}} hasNextPage endCursor}}}}"
    );
    let snapshot = format!(
        "{{sharedBookSnapshot(book:\"{book}\"){{book{{{FIELDS}}} orders{{{FIELDS}}} \
         levels{{{FIELDS}}} sync{{{SYNC}}}}}}}"
    );
    for query in [markets, snapshot] {
        let response = schema.execute(query.as_str()).await;
        assert!(response.errors.is_empty(), "{query}: {:?}", response.errors);
    }
}
