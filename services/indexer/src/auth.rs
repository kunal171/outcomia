//! Wallet ownership creates a user/session; it never credits a financial balance.
use axum::{
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use solana_pubkey::Pubkey;
use sqlx::{PgPool, Row};
use std::{
    net::{IpAddr, Ipv6Addr, SocketAddr},
    str::FromStr,
    sync::Arc,
};

#[derive(Clone)]
pub struct AuthState {
    pub pool: PgPool,
    pub origin: Arc<str>,
    pub domain: Arc<str>,
    pub secure: bool,
    /// Secret the app proxy sends with the browser's IP; see `client_key`.
    pub proxy_secret: Option<Arc<str>>,
    /// Canton sign-in and linking; off when not configured.
    pub canton: Option<crate::canton_auth::CantonAuth>,
    pub passkeys: Option<Arc<webauthn_rs::Webauthn>>,
    pub(crate) smart_wallet: Option<crate::smart_wallet_auth::SmartWalletAuth>,
}
#[derive(Debug)]
pub struct AuthError(pub StatusCode, pub &'static str);
impl IntoResponse for AuthError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({"error":self.1}))).into_response()
    }
}
impl From<sqlx::Error> for AuthError {
    fn from(_: sqlx::Error) -> Self {
        Self(
            StatusCode::SERVICE_UNAVAILABLE,
            "Authentication storage unavailable",
        )
    }
}
pub(crate) type Result<T> = std::result::Result<T, AuthError>;
pub(crate) const SESSION: &str = "outcomia_session";
/// Challenges any one client may request per minute.
const CHALLENGES_PER_CLIENT: i64 = 10;
/// Of those, for one wallet or party. Asking needs no proof of ownership, so
/// requests by other clients never count.
const CHALLENGES_PER_ACCOUNT: i64 = 5;
/// When all clients together pass this many a minute, each gets fewer, but no
/// client is refused because of the others.
const CHALLENGES_BUSY: i64 = 600;
const CHALLENGES_PER_CLIENT_BUSY: i64 = 3;
/// A client's challenges in the last minute, and everyone's.
#[derive(sqlx::FromRow)]
pub(crate) struct Recent {
    pub everyone: i64,
    pub client: i64,
    pub account: i64,
}
impl Recent {
    /// Errors: the client has asked too often.
    pub(crate) fn check(&self) -> Result<()> {
        let most = if self.everyone >= CHALLENGES_BUSY {
            CHALLENGES_PER_CLIENT_BUSY
        } else {
            CHALLENGES_PER_CLIENT
        };
        if self.client >= most || self.account >= CHALLENGES_PER_ACCOUNT {
            return Err(AuthError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-in requests; retry shortly",
            ));
        }
        Ok(())
    }
}
/// Makes one client's requests take turns, so parallel ones cannot pass its
/// limit. Other clients do not wait. `kind` separates the challenge tables.
pub(crate) async fn lock_client(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    kind: i64,
    client: &str,
) -> sqlx::Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,$2))")
        .bind(client)
        .bind(kind)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
/// Headers set by the app's server-side proxy, never trusted without the secret.
pub(crate) const CLIENT_IP_HEADER: &str = "x-outcomia-client-ip";
pub(crate) const PROXY_TOKEN_HEADER: &str = "x-outcomia-proxy-token";
pub(crate) const CHALLENGE: &str = "outcomia_challenge";
fn bad() -> AuthError {
    AuthError(
        StatusCode::UNAUTHORIZED,
        "Invalid or expired wallet sign-in",
    )
}
pub(crate) fn random() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    bs58::encode(bytes).into_string()
}
pub fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
pub(crate) fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|s| s.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.to_owned())
}
pub(crate) fn set_cookie(name: &str, value: &str, seconds: u32, secure: bool) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{name}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={seconds}{}",
        if secure { "; Secure" } else { "" }
    ))
    .expect("generated cookie")
}
pub(crate) fn check_origin(state: &AuthState, headers: &HeaderMap) -> Result<()> {
    if headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(state.origin.as_ref()) {
        return Err(AuthError(StatusCode::FORBIDDEN, "Sign-in origin mismatch"));
    }
    Ok(())
}
pub fn state(pool: PgPool, origin: &str) -> std::result::Result<AuthState, String> {
    let uri = axum::http::Uri::from_str(origin).map_err(|_| "Invalid APP_ORIGIN")?;
    let domain = uri
        .authority()
        .ok_or("APP_ORIGIN needs an authority")?
        .as_str();
    let secure = uri.scheme_str() == Some("https");
    let local = matches!(uri.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if (!secure && !(uri.scheme_str() == Some("http") && local))
        || uri.path() != "/"
        || uri.query().is_some()
        || origin.ends_with('/')
        || domain.contains('@')
    {
        return Err("APP_ORIGIN must be an HTTPS origin (HTTP is allowed only on loopback), without a trailing slash".into());
    }
    Ok(AuthState {
        pool,
        origin: origin.into(),
        domain: domain.into(),
        secure,
        proxy_secret: None,
        canton: None,
        passkeys: None,
        smart_wallet: None,
    })
}
impl AuthState {
    /// Use the configured HTTPS origin as the WebAuthn origin and its host as the RP ID.
    pub fn with_passkeys(mut self, enabled: bool) -> std::result::Result<Self, String> {
        if enabled {
            let origin = webauthn_rs::prelude::Url::parse(&self.origin)
                .map_err(|_| "Invalid passkey origin")?;
            let host = origin.host_str().ok_or("Missing passkey host")?;
            self.passkeys = Some(Arc::new(
                webauthn_rs::WebauthnBuilder::new(host, &origin)
                    .map_err(|_| "Invalid passkey relying party")?
                    .rp_name("Outcomia")
                    .build()
                    .map_err(|_| "Invalid passkey configuration")?,
            ));
        }
        Ok(self)
    }

    /// Inputs: optional proxy secret. Errors: a secret shorter than 32 bytes.
    /// Returns: state that trusts forwarded client IPs only with that secret.
    pub fn with_proxy_secret(
        mut self,
        secret: Option<String>,
    ) -> std::result::Result<Self, String> {
        if let Some(secret) = secret {
            if secret.len() < 32 {
                return Err("INDEXER_PROXY_SECRET must be at least 32 characters".into());
            }
            self.proxy_secret = Some(secret.into());
        }
        Ok(self)
    }
}
/// Compares secrets without stopping at the first differing byte.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0_u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
/// Rate-limit identity for one sign-in request, stored only as a digest.
///
/// The app's server-side proxy forwards the browser's IP with a shared secret;
/// that IP is trusted only when the secret matches, because the API port is
/// public and any caller could otherwise forge the header. Without it, the TCP
/// peer address is used (behind a load balancer that is the balancer itself,
/// so direct callers share one bucket).
pub(crate) fn client_key(
    state: &AuthState,
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
) -> String {
    match (forwarded_ip(state, headers), peer) {
        (Some(ip), _) => hash(&format!("client:{ip}")),
        (None, Some(addr)) => hash(&format!("peer:{}", addr.ip())),
        (None, None) => hash("unknown"),
    }
}
/// One subscriber usually controls a whole IPv6 /64, so it counts as one client.
fn network(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & (!0 << 64))),
        v4 => v4,
    }
}
/// The browser's network, when the app's proxy vouches for it with the secret.
pub(crate) fn forwarded_ip(state: &AuthState, headers: &HeaderMap) -> Option<IpAddr> {
    state.proxy_secret.as_deref().and_then(|secret| {
        let token = headers.get(PROXY_TOKEN_HEADER)?.to_str().ok()?;
        if !constant_time_eq(token.as_bytes(), secret.as_bytes()) {
            return None;
        }
        headers
            .get(CLIENT_IP_HEADER)?
            .to_str()
            .ok()?
            .trim()
            .parse::<IpAddr>()
            .ok()
            .map(network)
    })
}
#[derive(Deserialize)]
struct WalletInput {
    wallet: String,
    #[serde(default)]
    link_passkey_wallet: bool,
}
#[derive(Deserialize)]
struct VerifyInput {
    wallet: String,
    nonce: String,
    signature: String,
}
#[derive(Serialize)]
struct ChallengeResponse {
    nonce: String,
    message: String,
}
/// The signed-in user: a Solana wallet, Canton parties, or both.
#[derive(Clone, Debug, Serialize)]
pub struct User {
    pub id: String,
    /// Solana wallet; `None` for a Canton-only user.
    pub wallet: Option<String>,
    /// Canton parties proven on the ledger, oldest first.
    pub parties: Vec<String>,
    #[serde(rename = "hasPasskey")]
    pub has_passkey: bool,
}
async fn challenge(
    State(state): State<AuthState>,
    peer: Option<axum::Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(input): Json<WalletInput>,
) -> Result<Response> {
    check_origin(&state, &headers)?;
    Pubkey::from_str(&input.wallet).map_err(|_| bad())?;
    let client = client_key(
        &state,
        &headers,
        peer.map(|axum::Extension(ConnectInfo(a))| a),
    );
    let nonce = random();
    let mut tx = state.pool.begin().await?;
    let link_session = if input.link_passkey_wallet {
        if state.passkeys.is_none() {
            return Err(AuthError(
                StatusCode::NOT_FOUND,
                "Passkey sign-in is unavailable",
            ));
        }
        let session = lock_active_session(&mut tx, &headers)
            .await?
            .ok_or_else(signed_out)?;
        if session.method != "passkey" || session.wallet.is_some() {
            return Err(bad());
        }
        Some(session.digest)
    } else {
        None
    };
    lock_client(&mut tx, 718219491, &client).await?;
    // Skips rows another request is deleting instead of waiting for it.
    sqlx::query("DELETE FROM login_challenges WHERE challenge_hash IN (SELECT challenge_hash FROM login_challenges WHERE expires_at<NOW() LIMIT 1000 FOR UPDATE SKIP LOCKED)")
        .execute(&mut *tx)
        .await?;
    let recent: Recent = sqlx::query_as("SELECT COUNT(*) AS everyone,COUNT(*) FILTER(WHERE client_hash=$2) AS client,COUNT(*) FILTER(WHERE client_hash=$2 AND wallet_address=$1) AS account FROM login_challenges WHERE created_at>NOW()-INTERVAL '1 minute'").bind(&input.wallet).bind(&client).fetch_one(&mut *tx).await?;
    recent.check()?;
    let (issued,expires):(String,String)=sqlx::query_as("SELECT to_char(NOW() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),to_char((NOW()+INTERVAL '5 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')").fetch_one(&mut *tx).await?;
    let statement = if link_session.is_some() {
        "Link this Solana wallet to your signed-in Outcomia profile."
    } else {
        "Sign in to Outcomia."
    };
    let action = if link_session.is_some() {
        "verify"
    } else {
        "sign in with"
    };
    let message=format!("{} wants you to {action} your Solana account:\n{}\n\n{statement}\n\nURI: {}\nVersion: 1\nChain ID: devnet\nNonce: {}\nIssued At: {}\nExpiration Time: {}",state.domain,input.wallet,state.origin,nonce,issued,expires);
    sqlx::query("INSERT INTO login_challenges(challenge_hash,wallet_address,domain,message,expires_at,client_hash,passkey_link_session) VALUES($1,$2,$3,$4,NOW()+INTERVAL '5 minutes',$5,$6)")
        .bind(hash(&nonce)).bind(&input.wallet).bind(state.origin.as_ref()).bind(&message).bind(&client).bind(&link_session).execute(&mut *tx).await?;
    tx.commit().await?;
    let mut response = Json(ChallengeResponse {
        nonce: nonce.clone(),
        message,
    })
    .into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        set_cookie(CHALLENGE, &nonce, 300, state.secure),
    );
    Ok(response)
}
pub fn verify_signature(wallet: &str, message: &str, signature: &str) -> Result<()> {
    let key = Pubkey::from_str(wallet).map_err(|_| bad())?;
    let key = VerifyingKey::from_bytes(&key.to_bytes()).map_err(|_| bad())?;
    let bytes = STANDARD.decode(signature).map_err(|_| bad())?;
    let signature = Signature::from_slice(&bytes).map_err(|_| bad())?;
    key.verify_strict(message.as_bytes(), &signature)
        .map_err(|_| bad())
}
/// Checks the browser-bound challenge and the wallet's signature over it, and
/// consumes the challenge. Errors: any mismatch, expiry or replay.
async fn consume_solana_challenge(
    state: &AuthState,
    headers: &HeaderMap,
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    input: &VerifyInput,
    passkey_link_session: Option<&str>,
) -> Result<()> {
    if input.nonce.len() > 64
        || input.signature.len() > 128
        || cookie(headers, CHALLENGE).as_deref() != Some(input.nonce.as_str())
    {
        return Err(bad());
    }
    let row=sqlx::query("SELECT message FROM login_challenges WHERE challenge_hash=$1 AND wallet_address=$2 AND domain=$3 AND passkey_link_session IS NOT DISTINCT FROM $4 AND ($4::text IS NULL OR passkey_link_approved) AND consumed_at IS NULL AND expires_at>NOW() FOR UPDATE")
        .bind(hash(&input.nonce)).bind(&input.wallet).bind(state.origin.as_ref()).bind(passkey_link_session).fetch_optional(&mut **tx).await?.ok_or_else(bad)?;
    verify_signature(
        &input.wallet,
        &row.get::<String, _>("message"),
        &input.signature,
    )?;
    sqlx::query("UPDATE login_challenges SET consumed_at=NOW() WHERE challenge_hash=$1")
        .bind(hash(&input.nonce))
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Sessions end after 2 hours without a request and 24 hours after sign-in,
/// however active (the SQL below spells out both intervals).
const SESSION_MAX_SECONDS: u32 = 24 * 60 * 60;

/// How a session was proven: a Solana message signature or a Canton claim.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SignInMethod {
    Solana,
    Canton,
    Passkey,
}
impl SignInMethod {
    fn as_str(self) -> &'static str {
        match self {
            Self::Solana => "solana",
            Self::Canton => "canton",
            Self::Passkey => "passkey",
        }
    }
}

/// Starts a session for `user_id`, rotating the browser's previous one. It
/// ends after 2 hours without activity or 24 hours after sign-in. A Canton
/// sign-in records its `party`, so unlinking the party ends the session.
/// Returns: the session token for the cookie; only its digest is stored.
pub(crate) async fn start_session(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    headers: &HeaderMap,
    user_id: &str,
    challenge_hash: &str,
    method: SignInMethod,
    party: Option<&str>,
) -> Result<String> {
    if let Some(old) = cookie(headers, SESSION) {
        sqlx::query("DELETE FROM user_sessions WHERE token_hash=$1")
            .bind(hash(&old))
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query(
        "DELETE FROM user_sessions WHERE expires_at<NOW() OR last_seen_at<NOW()-INTERVAL '2 hours'",
    )
    .execute(&mut **tx)
    .await?;
    let token = random();
    sqlx::query("INSERT INTO user_sessions(token_hash,user_id,expires_at,challenge_hash,method,party) VALUES($1,$2::uuid,NOW()+INTERVAL '24 hours',$3,$4,$5)")
        .bind(hash(&token))
        .bind(user_id)
        .bind(challenge_hash)
        .bind(method.as_str())
        .bind(party)
        .execute(&mut **tx)
        .await?;
    Ok(token)
}

/// The user's JSON with the new session cookie set and the challenge cleared.
pub(crate) fn session_response(state: &AuthState, user: User, token: &str) -> Response {
    let mut response = Json(user).into_response();
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(SESSION, token, SESSION_MAX_SECONDS, state.secure),
    );
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(CHALLENGE, "", 0, state.secure),
    );
    response
}

/// Loads a user with its linked Canton parties.
pub(crate) async fn load_user(executor: impl sqlx::PgExecutor<'_>, user_id: &str) -> Result<User> {
    let (wallet, parties, has_passkey): (Option<String>, Vec<String>, bool) = sqlx::query_as(
        "SELECT u.wallet_address,
                ARRAY(SELECT a.party FROM canton_accounts a WHERE a.user_id=u.id ORDER BY a.linked_at,a.party),
                EXISTS(SELECT 1 FROM passkey_credentials p WHERE p.user_id=u.id)
           FROM users u WHERE u.id=$1::uuid",
    )
    .bind(user_id)
    .fetch_one(executor)
    .await?;
    Ok(User {
        id: user_id.to_owned(),
        wallet,
        parties,
        has_passkey,
    })
}

async fn verify(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<VerifyInput>,
) -> Result<Response> {
    check_origin(&state, &headers)?;
    let mut tx = state.pool.begin().await?;
    consume_solana_challenge(&state, &headers, &mut tx, &input, None).await?;
    let id:String=sqlx::query_scalar("INSERT INTO users(wallet_address,last_login_at,verified_at) VALUES($1,NOW(),NOW()) ON CONFLICT(wallet_address) DO UPDATE SET last_login_at=NOW(),verified_at=COALESCE(users.verified_at,NOW()) RETURNING id::text")
        .bind(&input.wallet).fetch_one(&mut *tx).await?;
    let token = start_session(
        &mut tx,
        &headers,
        &id,
        &hash(&input.nonce),
        SignInMethod::Solana,
        None,
    )
    .await?;
    sqlx::query("INSERT INTO tracked_wallets(owner) VALUES($1) ON CONFLICT(owner) DO UPDATE SET requested_at=NOW()").bind(&input.wallet).execute(&mut *tx).await?;
    let user = load_user(&mut *tx, &id).await?;
    tx.commit().await?;
    Ok(session_response(&state, user, &token))
}

/// A Canton-only user adds a Solana wallet, proven by the same signed
/// challenge as sign-in. If the wallet already has its own user, the Canton
/// user is merged into it (refused when both have profiles) and this browser's
/// session moves with it.
async fn link_solana(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<VerifyInput>,
) -> Result<Response> {
    check_origin(&state, &headers)?;
    let mut tx = state.pool.begin().await?;
    let session = lock_active_session(&mut tx, &headers)
        .await?
        .ok_or_else(signed_out)?;
    if session.wallet.is_some() {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "This profile already has a Solana wallet",
        ));
    }
    let link_digest = (session.method == "passkey").then_some(session.digest.as_str());
    if link_digest.is_some() && state.passkeys.is_none() {
        return Err(bad());
    }
    let user = load_user(&mut *tx, &session.user_id).await?;
    consume_solana_challenge(&state, &headers, &mut tx, &input, link_digest).await?;
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id::text FROM users WHERE wallet_address=$1 FOR UPDATE")
            .bind(&input.wallet)
            .fetch_optional(&mut *tx)
            .await?;
    let owner = match existing {
        None => {
            sqlx::query("UPDATE users SET wallet_address=$2,verified_at=COALESCE(verified_at,NOW()) WHERE id=$1::uuid")
                .bind(&user.id).bind(&input.wallet).execute(&mut *tx).await?;
            sqlx::query("UPDATE profiles SET wallet=$2,updated_at=NOW() WHERE user_id=$1::uuid")
                .bind(&user.id)
                .bind(&input.wallet)
                .execute(&mut *tx)
                .await?;
            user.id.clone()
        }
        Some(into) => {
            let token = cookie(&headers, SESSION).unwrap_or_default();
            merge_canton_user(&mut tx, &user.id, &into, Some(&token)).await?;
            into
        }
    };
    sqlx::query("INSERT INTO tracked_wallets(owner) VALUES($1) ON CONFLICT(owner) DO UPDATE SET requested_at=NOW()").bind(&input.wallet).execute(&mut *tx).await?;
    let linked = load_user(&mut *tx, &owner).await?;
    tx.commit().await?;
    let mut response = Json(linked).into_response();
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(CHALLENGE, "", 0, state.secure),
    );
    Ok(response)
}

/// Moves a Canton-only user's parties and profile into `into`, then deletes
/// it. `keep_session` (a token) moves that one session too; other sessions of
/// the merged user end. Errors: both users have profiles, or `from` has a
/// Solana wallet (two wallets are never combined).
pub(crate) async fn merge_canton_user(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    from: &str,
    into: &str,
    keep_session: Option<&str>,
) -> Result<()> {
    let (wallet, profiles): (Option<String>, i64) = sqlx::query_as(
        "SELECT (SELECT wallet_address FROM users WHERE id=$1::uuid),
                (SELECT COUNT(*) FROM profiles WHERE user_id IN ($1::uuid,$2::uuid))",
    )
    .bind(from)
    .bind(into)
    .fetch_one(&mut **tx)
    .await?;
    if wallet.is_some() {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "That account belongs to another profile",
        ));
    }
    if profiles > 1 {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "Both accounts already have profiles; delete one before linking",
        ));
    }
    let parties: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM canton_accounts WHERE user_id IN ($1::uuid,$2::uuid)",
    )
    .bind(from)
    .bind(into)
    .fetch_one(&mut **tx)
    .await?;
    if parties > crate::canton_auth::MAX_PARTIES {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "A profile can link at most 5 Canton parties",
        ));
    }
    sqlx::query("UPDATE canton_accounts SET user_id=$2::uuid WHERE user_id=$1::uuid")
        .bind(from)
        .bind(into)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE profiles SET user_id=$2::uuid,wallet=(SELECT wallet_address FROM users WHERE id=$2::uuid),updated_at=NOW() WHERE user_id=$1::uuid")
        .bind(from).bind(into).execute(&mut **tx).await?;
    if let Some(token) = keep_session {
        sqlx::query(
            "UPDATE user_sessions SET user_id=$2::uuid WHERE user_id=$1::uuid AND token_hash=$3",
        )
        .bind(from)
        .bind(into)
        .bind(hash(token))
        .execute(&mut **tx)
        .await?;
    }
    let passkeys: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM passkey_credentials WHERE user_id IN ($1::uuid,$2::uuid)",
    )
    .bind(from)
    .bind(into)
    .fetch_one(&mut **tx)
    .await?;
    if passkeys > 1 {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "Both accounts already have a passkey",
        ));
    }
    sqlx::query("UPDATE passkey_credentials SET user_id=$2::uuid WHERE user_id=$1::uuid")
        .bind(from)
        .bind(into)
        .execute(&mut **tx)
        .await?;
    // Preserve contest ownership and incoming invitations when linking accounts.
    let conflicting_entries: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM gameday_teams a JOIN gameday_teams b USING(fixture)
                       WHERE a.owner=$1::uuid AND b.owner=$2::uuid)",
    )
    .bind(from)
    .bind(into)
    .fetch_one(&mut **tx)
    .await?;
    if conflicting_entries {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "Both accounts have a team in the same GameDay fixture",
        ));
    }
    sqlx::query("UPDATE gameday_teams SET owner=$2::uuid WHERE owner=$1::uuid")
        .bind(from)
        .bind(into)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE gameday_teams SET recipient=$2::uuid WHERE recipient=$1::uuid")
        .bind(from)
        .bind(into)
        .execute(&mut **tx)
        .await?;
    sqlx::query("DELETE FROM users WHERE id=$1::uuid")
        .bind(from)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Locks live session and account rows during credential and wallet links.
#[derive(sqlx::FromRow)]
pub(crate) struct RestrictedSession {
    pub user_id: String,
    pub wallet: Option<String>,
    pub method: String,
    pub digest: String,
}

pub(crate) async fn lock_active_session(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    headers: &HeaderMap,
) -> Result<Option<RestrictedSession>> {
    let Some(token) = cookie(headers, SESSION).filter(|token| token.len() <= 64) else {
        return Ok(None);
    };
    sqlx::query_as(
        "SELECT u.id::text AS user_id, u.wallet_address AS wallet, s.method, s.token_hash AS digest
           FROM user_sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token_hash=$1 AND u.verified_at IS NOT NULL
            AND s.expires_at>NOW() AND s.last_seen_at>NOW()-INTERVAL '2 hours'
          FOR UPDATE OF s,u",
    )
    .bind(hash(&token))
    .fetch_optional(&mut **tx)
    .await
    .map_err(Into::into)
}

pub(crate) fn signed_out() -> AuthError {
    AuthError(StatusCode::UNAUTHORIZED, "Sign in first")
}

pub async fn current(pool: &PgPool, headers: &HeaderMap) -> Result<Option<User>> {
    Ok(current_session(pool, headers).await?.map(|s| s.user))
}

/// The signed-in user with how the session was proven.
#[derive(Clone, Debug, Serialize)]
pub struct Session {
    #[serde(flatten)]
    pub user: User,
    /// "solana", "canton", or "passkey".
    #[serde(rename = "signedInWith")]
    pub method: String,
}

/// Loads the browser's session if it is unexpired and was used within
/// the last 2 hours, and records this request as activity.
pub async fn current_session(pool: &PgPool, headers: &HeaderMap) -> Result<Option<Session>> {
    let Some(token) = cookie(headers, SESSION) else {
        return Ok(None);
    };
    if token.len() > 64 {
        return Ok(None);
    }
    let digest = hash(&token);
    let row: Option<(String, String)> = sqlx::query_as(
        "UPDATE user_sessions s SET last_seen_at=NOW() FROM users u
          WHERE s.token_hash=$1 AND s.user_id=u.id AND u.verified_at IS NOT NULL
            AND s.expires_at>NOW() AND s.last_seen_at>NOW()-INTERVAL '2 hours'
          RETURNING u.id::text, s.method",
    )
    .bind(&digest)
    .fetch_optional(pool)
    .await?;
    let Some((id, method)) = row else {
        return Ok(None);
    };
    let user = load_user(pool, &id).await?;
    if let Some(wallet) = &user.wallet {
        sqlx::query("UPDATE tracked_wallets SET requested_at=NOW() WHERE owner=$1 AND requested_at<NOW()-INTERVAL '1 minute'").bind(wallet).execute(pool).await?;
    }
    Ok(Some(Session { user, method }))
}
async fn me(State(state): State<AuthState>, headers: HeaderMap) -> Result<Json<Option<Session>>> {
    Ok(Json(current_session(&state.pool, &headers).await?))
}

async fn logout(State(state): State<AuthState>, headers: HeaderMap) -> Result<Response> {
    check_origin(&state, &headers)?;
    if let Some(nonce) = cookie(&headers, CHALLENGE) {
        let mut tx = state.pool.begin().await?;
        sqlx::query("UPDATE login_challenges SET consumed_at=NOW() WHERE challenge_hash=$1")
            .bind(hash(&nonce))
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM user_sessions WHERE challenge_hash=$1")
            .bind(hash(&nonce))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    if let Some(nonce) = cookie(&headers, crate::passkey_auth::COOKIE).filter(|n| n.len() <= 64) {
        let mut tx = state.pool.begin().await?;
        sqlx::query("DELETE FROM passkey_challenges WHERE challenge_hash=$1")
            .bind(hash(&nonce))
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM user_sessions WHERE method='passkey' AND challenge_hash=$1")
            .bind(hash(&nonce))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    if let Some(token) = cookie(&headers, SESSION) {
        sqlx::query("DELETE FROM user_sessions WHERE token_hash=$1")
            .bind(hash(&token))
            .execute(&state.pool)
            .await?;
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(crate::passkey_auth::COOKIE, "", 0, state.secure),
    );
    response
        .headers_mut()
        .append(header::SET_COOKIE, set_cookie(SESSION, "", 0, state.secure));
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(CHALLENGE, "", 0, state.secure),
    );
    Ok(response)
}
/// Ends every session of the signed-in user, on every device, and clears
/// this browser's cookies. For a lost device or a leaked session.
async fn logout_all(State(state): State<AuthState>, headers: HeaderMap) -> Result<Response> {
    check_origin(&state, &headers)?;
    if let Some(user) = current(&state.pool, &headers).await? {
        sqlx::query("DELETE FROM user_sessions WHERE user_id=$1::uuid")
            .bind(&user.id)
            .execute(&state.pool)
            .await?;
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(crate::passkey_auth::COOKIE, "", 0, state.secure),
    );
    response
        .headers_mut()
        .append(header::SET_COOKIE, set_cookie(SESSION, "", 0, state.secure));
    response.headers_mut().append(
        header::SET_COOKIE,
        set_cookie(CHALLENGE, "", 0, state.secure),
    );
    Ok(response)
}
pub fn router(state: AuthState) -> Router {
    Router::new()
        .route("/auth/challenge", post(challenge))
        .route("/auth/verify", post(verify))
        .route("/auth/solana/link", post(link_solana))
        .merge(crate::canton_auth::routes())
        .merge(crate::passkey_auth::routes())
        .merge(crate::smart_wallet_auth::routes())
        .route("/auth/me", get(me))
        .route("/auth/logout", post(logout))
        .route("/auth/logout-all", post(logout_all))
        .with_state(state)
}
#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    const SECRET: &str = "0123456789abcdef0123456789abcdef";
    fn proxied(ip: &str, token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(CLIENT_IP_HEADER, HeaderValue::from_str(ip).unwrap());
        headers.insert(PROXY_TOKEN_HEADER, HeaderValue::from_str(token).unwrap());
        headers
    }
    async fn lazy_state(secret: Option<&str>) -> AuthState {
        let pool = PgPool::connect_lazy("postgres://unused/unused").unwrap();
        state(pool, "http://localhost:3000")
            .unwrap()
            .with_proxy_secret(secret.map(str::to_owned))
            .unwrap()
    }
    #[tokio::test]
    async fn forwarded_client_ip_is_trusted_only_with_the_proxy_secret() {
        let peer: SocketAddr = "10.0.0.9:443".parse().unwrap();
        let state = lazy_state(Some(SECRET)).await;
        let a = client_key(&state, &proxied("203.0.113.7", SECRET), Some(peer));
        let b = client_key(&state, &proxied("203.0.113.8", SECRET), Some(peer));
        assert_ne!(
            a, b,
            "distinct browsers behind the proxy get distinct buckets"
        );
        assert_eq!(a, hash("client:203.0.113.7"));
        // A forged or missing token falls back to the TCP peer.
        let forged = client_key(&state, &proxied("203.0.113.7", "wrong-secret"), Some(peer));
        assert_eq!(forged, hash("peer:10.0.0.9"));
        assert_eq!(client_key(&state, &HeaderMap::new(), Some(peer)), forged);
        // An unparsable forwarded IP is never used.
        assert_eq!(
            client_key(&state, &proxied("not-an-ip", SECRET), Some(peer)),
            forged
        );
        // Without a configured secret, forwarded headers are ignored entirely.
        let open = lazy_state(None).await;
        assert_eq!(
            client_key(&open, &proxied("203.0.113.7", SECRET), Some(peer)),
            forged
        );
        assert_eq!(client_key(&open, &HeaderMap::new(), None), hash("unknown"));
    }
    #[tokio::test]
    async fn proxy_secret_must_be_long_and_compares_exactly() {
        let pool = PgPool::connect_lazy("postgres://unused/unused").unwrap();
        let base = state(pool, "http://localhost:3000").unwrap();
        assert!(base
            .clone()
            .with_proxy_secret(Some("short".into()))
            .is_err());
        assert!(base.with_proxy_secret(Some(SECRET.into())).is_ok());
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn one_client_cycling_wallets_cannot_block_other_clients(pool: PgPool) {
        use axum::{body::Body, http::Request};
        use tower::ServiceExt;
        let app = router(
            state(pool, "http://localhost:3000")
                .unwrap()
                .with_proxy_secret(Some(SECRET.into()))
                .unwrap(),
        );
        let ask = |ip: &str, seed: u8| {
            let wallet = bs58::encode(
                SigningKey::from_bytes(&[seed; 32])
                    .verifying_key()
                    .to_bytes(),
            )
            .into_string();
            Request::builder()
                .uri("/auth/challenge")
                .method("POST")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .header(CLIENT_IP_HEADER, ip)
                .header(PROXY_TOKEN_HEADER, SECRET)
                .body(Body::from(serde_json::json!({"wallet":wallet}).to_string()))
                .unwrap()
        };
        // The attacker rotates a fresh wallet on every request.
        for seed in 1..=CHALLENGES_PER_CLIENT as u8 {
            let response = app
                .clone()
                .oneshot(ask("198.51.100.1", seed))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
        }
        let blocked = app.clone().oneshot(ask("198.51.100.1", 99)).await.unwrap();
        assert_eq!(blocked.status(), StatusCode::TOO_MANY_REQUESTS);
        // Another browser is unaffected.
        let other = app.clone().oneshot(ask("198.51.100.2", 100)).await.unwrap();
        assert_eq!(other.status(), StatusCode::OK);
    }
    fn ask(ip: &str, wallet: &str) -> axum::http::Request<axum::body::Body> {
        axum::http::Request::builder()
            .uri("/auth/challenge")
            .method("POST")
            .header("content-type", "application/json")
            .header("origin", "http://localhost:3000")
            .header(CLIENT_IP_HEADER, ip)
            .header(PROXY_TOKEN_HEADER, SECRET)
            .body(axum::body::Body::from(
                serde_json::json!({ "wallet": wallet }).to_string(),
            ))
            .unwrap()
    }
    fn limited_app(pool: PgPool) -> Router {
        router(
            state(pool, "http://localhost:3000")
                .unwrap()
                .with_proxy_secret(Some(SECRET.into()))
                .unwrap(),
        )
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn strangers_cannot_use_up_a_wallets_sign_ins(pool: PgPool) {
        use tower::ServiceExt;
        let app = limited_app(pool);
        let wallet = Pubkey::from([7; 32]).to_string();
        let status = |ip: String| {
            let request = ask(&ip, &wallet);
            let app = app.clone();
            async move { app.oneshot(request).await.unwrap().status() }
        };
        for attacker in 1..=4 {
            for _ in 0..5 {
                status(format!("198.51.100.{attacker}")).await;
            }
        }
        assert_eq!(
            status("198.51.100.1".into()).await,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(status("203.0.113.1".into()).await, StatusCode::OK);
        // Addresses in one IPv6 network are one client.
        for n in 0..5 {
            status(format!("2001:db8::{n}")).await;
        }
        assert_eq!(
            status("2001:db8::ffff".into()).await,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(status("2001:db8:0:1::1".into()).await, StatusCode::OK);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn a_flood_lowers_limits_but_does_not_stop_new_clients(pool: PgPool) {
        use tower::ServiceExt;
        sqlx::query("INSERT INTO login_challenges(challenge_hash,wallet_address,domain,message,expires_at,client_hash) SELECT md5(n::text),'w','d','m',NOW()+INTERVAL '5 minutes','c'||n FROM generate_series(1,600) n")
            .execute(&pool).await.unwrap();
        let app = limited_app(pool);
        let wallet = Pubkey::from([7; 32]).to_string();
        let mut seen = vec![];
        for _ in 0..4 {
            seen.push(
                app.clone()
                    .oneshot(ask("203.0.113.1", &wallet))
                    .await
                    .unwrap()
                    .status()
                    .as_u16(),
            );
        }
        assert_eq!(seen, [200, 200, 200, 429]);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn parallel_requests_cannot_pass_a_clients_limit(pool: PgPool) {
        use tower::ServiceExt;
        let app = limited_app(pool);
        let wallet = Pubkey::from([7; 32]).to_string();
        let all = futures_util::future::join_all(
            (0..20).map(|_| app.clone().oneshot(ask("203.0.113.1", &wallet))),
        )
        .await;
        let issued = all
            .into_iter()
            .filter(|r| r.as_ref().unwrap().status() == StatusCode::OK)
            .count();
        assert_eq!(issued as i64, 5);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn one_slow_sign_in_does_not_hold_up_other_clients(pool: PgPool) {
        use tower::ServiceExt;
        // Another client's request is in progress and holds its lock, as
        // well as an expired challenge it is deleting.
        sqlx::query("INSERT INTO login_challenges(challenge_hash,wallet_address,domain,message,expires_at,client_hash) VALUES('h','w','d','m',NOW()-INTERVAL '1 minute','c')")
            .execute(&pool).await.unwrap();
        let mut held = pool.begin().await.unwrap();
        sqlx::query("SELECT pg_advisory_xact_lock(718219491), pg_advisory_xact_lock(hashtextextended('other',718219491))")
            .execute(&mut *held).await.unwrap();
        sqlx::query("DELETE FROM login_challenges WHERE challenge_hash='h'")
            .execute(&mut *held)
            .await
            .unwrap();
        let wallet = Pubkey::from([7; 32]).to_string();
        let response = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            limited_app(pool.clone()).oneshot(ask("203.0.113.1", &wallet)),
        )
        .await
        .expect("not blocked")
        .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn sessions_end_when_idle_or_too_old_and_report_their_method(pool: PgPool) {
        let user: String = sqlx::query_scalar(
            "INSERT INTO users(wallet_address,verified_at) VALUES('W1',NOW()) RETURNING id::text",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        // (token, method, last seen ago, expires in)
        let rows = [
            ("fresh", "solana", "1 minute", "23 hours"),
            ("canton", "canton", "1 hour", "23 hours"),
            ("idle", "solana", "3 hours", "20 hours"),
            ("expired", "solana", "1 minute", "-1 minute"),
        ];
        for (token, method, seen, expires) in rows {
            sqlx::query(
                "INSERT INTO user_sessions(token_hash,user_id,expires_at,last_seen_at,method,party)
                 VALUES($1,$2::uuid,NOW()+$3::interval,NOW()-$4::interval,$5,$6)",
            )
            .bind(hash(token))
            .bind(&user)
            .bind(expires)
            .bind(seen)
            .bind(method)
            .bind((method == "canton").then_some("alice::1220ab"))
            .execute(&pool)
            .await
            .unwrap();
        }
        let headers = |token: &str| {
            let mut h = HeaderMap::new();
            h.insert(
                header::COOKIE,
                format!("{SESSION}={token}").parse().unwrap(),
            );
            h
        };
        let fresh = current_session(&pool, &headers("fresh"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (fresh.user.id.as_str(), fresh.method.as_str()),
            (user.as_str(), "solana")
        );
        let json = serde_json::to_value(&fresh).unwrap();
        assert_eq!(json["signedInWith"], "solana");
        assert_eq!(json["wallet"], "W1");
        let canton = current_session(&pool, &headers("canton"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(canton.method, "canton");
        // Activity moves the idle clock forward.
        let recent: bool = sqlx::query_scalar(
            "SELECT last_seen_at>NOW()-INTERVAL '5 seconds' FROM user_sessions WHERE token_hash=$1",
        )
        .bind(hash("canton"))
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(recent);
        assert!(current_session(&pool, &headers("idle"))
            .await
            .unwrap()
            .is_none());
        assert!(current_session(&pool, &headers("expired"))
            .await
            .unwrap()
            .is_none());
        assert!(current(&pool, &headers("missing")).await.unwrap().is_none());
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn challenge_replay_origin_and_session_rotation(pool: PgPool) {
        use axum::{
            body::{to_bytes, Body},
            http::Request,
        };
        use tower::ServiceExt;
        let state = state(pool.clone(), "http://localhost:3000").unwrap();
        let app = router(state);
        let key = SigningKey::from_bytes(&[8; 32]);
        let wallet = bs58::encode(key.verifying_key().to_bytes()).into_string();
        // A deposit-discovered profile is upgraded, preserving its original ID.
        let discovered_id: String = sqlx::query_scalar("INSERT INTO users(wallet_address,registration_source,first_observed_slot) VALUES($1,'chain',50) RETURNING id::text")
            .bind(&wallet).fetch_one(&pool).await.unwrap();
        let request = |path: &str, body: serde_json::Value, cookie: &str, origin: &str| {
            Request::builder()
                .uri(path)
                .method("POST")
                .header("content-type", "application/json")
                .header("origin", origin)
                .header("cookie", cookie)
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let wrong = app
            .clone()
            .oneshot(request(
                "/auth/challenge",
                serde_json::json!({"wallet":wallet}),
                "",
                "http://other.example",
            ))
            .await
            .unwrap();
        assert_eq!(wrong.status(), StatusCode::FORBIDDEN);
        let response = app
            .clone()
            .oneshot(request(
                "/auth/challenge",
                serde_json::json!({"wallet":wallet}),
                "",
                "http://localhost:3000",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let binding = response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let doc: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 32768).await.unwrap()).unwrap();
        let payload = serde_json::json!({"wallet":wallet,"nonce":doc["nonce"],"signature":STANDARD.encode(key.sign(doc["message"].as_str().unwrap().as_bytes()).to_bytes())});
        let missing_cookie = app
            .clone()
            .oneshot(request(
                "/auth/verify",
                payload.clone(),
                "",
                "http://localhost:3000",
            ))
            .await
            .unwrap();
        assert_eq!(missing_cookie.status(), StatusCode::UNAUTHORIZED);
        let response = app
            .clone()
            .oneshot(request(
                "/auth/verify",
                payload.clone(),
                &binding,
                "http://localhost:3000",
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let session = response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|h| h.to_str().unwrap())
            .find(|h| h.starts_with("outcomia_session="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let replay = app
            .clone()
            .oneshot(request(
                "/auth/verify",
                payload,
                &binding,
                "http://localhost:3000",
            ))
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_str(&session).unwrap());
        assert_eq!(
            current(&pool, &headers).await.unwrap().unwrap().wallet,
            Some(wallet.clone())
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM users")
                .fetch_one(&pool)
                .await
                .unwrap(),
            1
        );
        let profile = sqlx::query("SELECT id::text,verified_at IS NOT NULL AS verified,last_login_at IS NOT NULL AS signed_in FROM users WHERE wallet_address=$1")
            .bind(&wallet).fetch_one(&pool).await.unwrap();
        assert_eq!(profile.get::<String, _>("id"), discovered_id);
        assert!(profile.get::<bool, _>("verified"));
        assert!(profile.get::<bool, _>("signed_in"));
        let logout = app
            .oneshot(request(
                "/auth/logout",
                serde_json::json!({}),
                &binding,
                "http://localhost:3000",
            ))
            .await
            .unwrap();
        assert_eq!(logout.status(), StatusCode::NO_CONTENT);
        assert!(current(&pool, &headers).await.unwrap().is_none());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM wallet_assets")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }

    #[test]
    fn signature_binds_exact_message_and_wallet() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let wallet = bs58::encode(key.verifying_key().to_bytes()).into_string();
        let signature = STANDARD.encode(key.sign(b"domain-bound nonce").to_bytes());
        assert!(verify_signature(&wallet, "domain-bound nonce", &signature).is_ok());
        assert!(verify_signature(&wallet, "another nonce", &signature).is_err());
        assert!(verify_signature(
            &bs58::encode([0; 32]).into_string(),
            "domain-bound nonce",
            &signature
        )
        .is_err());
        assert!(verify_signature(&wallet, "domain-bound nonce", "bad").is_err());
    }
}
