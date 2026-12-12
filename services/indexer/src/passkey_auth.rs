//! Passkeys prove an Outcomia profile. Wallet transaction authorization is separate.
use crate::auth::{
    check_origin, client_key, cookie, hash, load_user, lock_active_session, lock_client, random,
    session_response, set_cookie, signed_out, start_session, verify_signature, AuthError,
    AuthState, Recent, Result, SignInMethod, CHALLENGE,
};
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use std::net::SocketAddr;
use webauthn_rs::prelude::{
    COSEAlgorithm, DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Uuid, Webauthn,
};

pub(crate) const COOKIE: &str = "outcomia_passkey_challenge";
type Peer = Option<Extension<ConnectInfo<SocketAddr>>>;

fn invalid() -> AuthError {
    AuthError(
        StatusCode::UNAUTHORIZED,
        "Invalid or expired passkey request",
    )
}

fn conflict() -> AuthError {
    AuthError(StatusCode::CONFLICT, "This profile already has a passkey")
}

fn configured<'a>(state: &'a AuthState, headers: &HeaderMap) -> Result<&'a Webauthn> {
    let webauthn = state.passkeys.as_deref().ok_or(AuthError(
        StatusCode::NOT_FOUND,
        "Passkey sign-in is unavailable",
    ))?;
    check_origin(state, headers)?;
    Ok(webauthn)
}

/// Limits new challenges by trusted client network and expires old ceremony state.
async fn limit(
    state: &AuthState,
    tx: &mut Transaction<'_, Postgres>,
    headers: &HeaderMap,
    peer: Peer,
) -> Result<String> {
    let client = client_key(state, headers, peer.map(|Extension(ConnectInfo(a))| a));
    lock_client(tx, 583494600, &client).await?;
    sqlx::query(
        "DELETE FROM passkey_challenges WHERE challenge_hash IN
                 (SELECT challenge_hash FROM passkey_challenges WHERE expires_at<NOW()
                  LIMIT 1000 FOR UPDATE SKIP LOCKED)",
    )
    .execute(&mut **tx)
    .await?;
    let recent: Recent = sqlx::query_as(
        "SELECT COUNT(*) AS everyone, COUNT(*) FILTER(WHERE client_hash=$1) AS client,
                0::bigint AS account
           FROM passkey_challenges WHERE created_at>NOW()-INTERVAL '1 minute'",
    )
    .bind(&client)
    .fetch_one(&mut **tx)
    .await?;
    recent.check()?;
    Ok(client)
}

fn challenge_response(
    state: &AuthState,
    nonce: &str,
    options: impl Serialize,
    wallet_message: Option<String>,
) -> Response {
    let mut response = Json(serde_json::json!({
        "options": options,
        "walletMessage": wallet_message,
    }))
    .into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        set_cookie(COOKIE, nonce, 300, state.secure),
    );
    response
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterOptions {
    add_to_wallet: bool,
}

fn wallet_message(state: &AuthState, wallet: &str, nonce: &str) -> String {
    format!(
        "Add a passkey to your Outcomia profile.\n\nWallet: {wallet}\nOrigin: {}\nNonce: {nonce}\nValid for 5 minutes.",
        state.origin,
    )
}

async fn register_options(
    State(state): State<AuthState>,
    peer: Peer,
    headers: HeaderMap,
    Json(input): Json<RegisterOptions>,
) -> Result<Response> {
    let webauthn = configured(&state, &headers)?;
    let mut tx = state.pool.begin().await?;
    let client = limit(&state, &mut tx, &headers, peer).await?;
    let session = lock_active_session(&mut tx, &headers).await?;
    let handle = Uuid::new_v4();
    let nonce = random();
    let (kind, user_id, session_hash, wallet) = if input.add_to_wallet {
        let session = session.ok_or_else(signed_out)?;
        let wallet = session
            .wallet
            .filter(|_| session.method == "solana")
            .ok_or_else(invalid)?;
        if load_user(&mut *tx, &session.user_id).await?.has_passkey {
            return Err(conflict());
        }
        (
            "add",
            Some(session.user_id),
            Some(session.digest),
            Some(wallet),
        )
    } else {
        if session.is_some() {
            return Err(AuthError(
                StatusCode::CONFLICT,
                "Sign out before creating a new profile",
            ));
        }
        ("register", None, None, None)
    };
    let (mut options, registration) = webauthn
        .start_passkey_registration(handle, &format!("Outcomia {handle}"), "Outcomia", None)
        .map_err(|_| invalid())?;
    if state.smart_wallet.is_some() {
        // Keep the library's allowed algorithms and ask browsers to prefer
        // the one supported by Solana's wallet verifier.
        options.public_key.pub_key_cred_params
            .sort_by_key(|param| param.cose_alg() != Some(COSEAlgorithm::ES256));
    }
    // Browser sign-in discovers credentials by RP ID without a username.
    let mut options = serde_json::to_value(options).map_err(|_| invalid())?;
    options["publicKey"]["authenticatorSelection"]["residentKey"] = "required".into();
    options["publicKey"]["authenticatorSelection"]["requireResidentKey"] = true.into();
    sqlx::query(
        "INSERT INTO passkey_challenges
           (challenge_hash,kind,user_handle,user_id,session_hash,wallet,state,client_hash,expires_at)
         VALUES($1,$2,$3::uuid,$4::uuid,$5,$6,$7,$8,NOW()+INTERVAL '5 minutes')",
    )
    .bind(hash(&nonce)).bind(kind).bind(handle.to_string()).bind(user_id)
    .bind(session_hash).bind(&wallet)
    .bind(sqlx::types::Json(registration)).bind(client)
    .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(challenge_response(
        &state,
        &nonce,
        options,
        wallet.map(|address| wallet_message(&state, &address, &nonce)),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterInput {
    credential: RegisterPublicKeyCredential,
    wallet_signature: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Registration {
    handle: String,
    user_id: Option<String>,
    session_hash: Option<String>,
    wallet: Option<String>,
    state: sqlx::types::Json<PasskeyRegistration>,
}

fn nonce(headers: &HeaderMap) -> Result<String> {
    cookie(headers, COOKIE)
        .filter(|value| value.len() <= 64)
        .ok_or_else(invalid)
}

async fn register(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<RegisterInput>,
) -> Result<Response> {
    let webauthn = configured(&state, &headers)?;
    let nonce = nonce(&headers)?;
    let digest = hash(&nonce);
    let mut tx = state.pool.begin().await?;
    // Take the profile lock before the ceremony lock, consistent with enrollment.
    let session = lock_active_session(&mut tx, &headers).await?;
    let registration: Registration = sqlx::query_as(
        "SELECT user_handle::text AS handle,user_id::text,session_hash,wallet,state
           FROM passkey_challenges WHERE challenge_hash=$1 AND kind IN ('register','add')
            AND expires_at>NOW() FOR UPDATE",
    )
    .bind(&digest)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid)?;
    let passkey = webauthn
        .finish_passkey_registration(&input.credential, &registration.state.0)
        .map_err(|_| invalid())?;
    let user_id = match (registration.user_id, session) {
        (Some(user), Some(session))
            if session.user_id == user
                && session.method == "solana"
                && registration.session_hash.as_deref() == Some(&session.digest)
                && session.wallet == registration.wallet =>
        {
            let wallet = session.wallet.ok_or_else(invalid)?;
            let signature = input
                .wallet_signature
                .as_deref()
                .filter(|v| v.len() <= 128)
                .ok_or_else(invalid)?;
            verify_signature(&wallet, &wallet_message(&state, &wallet, &nonce), signature)?;
            user
        }
        (None, None) if input.wallet_signature.is_none() => {
            sqlx::query_scalar("INSERT INTO users(verified_at) VALUES(NOW()) RETURNING id::text")
                .fetch_one(&mut *tx)
                .await?
        }
        _ => return Err(invalid()),
    };
    let inserted = sqlx::query(
        "INSERT INTO passkey_credentials(credential_id,user_handle,user_id,credential)
         VALUES($1,$2::uuid,$3::uuid,$4) ON CONFLICT DO NOTHING",
    )
    .bind(passkey.cred_id().as_slice())
    .bind(registration.handle)
    .bind(&user_id)
    .bind(sqlx::types::Json(passkey))
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(conflict());
    }
    finish(&state, &headers, tx, &digest, &user_id).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignInOptions {
    wallet_link: Option<WalletLink>,
}

#[derive(Deserialize)]
struct WalletLink {
    wallet: String,
    nonce: String,
}

async fn sign_in_options(
    State(state): State<AuthState>,
    peer: Peer,
    headers: HeaderMap,
    Json(input): Json<SignInOptions>,
) -> Result<Response> {
    let webauthn = configured(&state, &headers)?;
    let mut tx = state.pool.begin().await?;
    let client = limit(&state, &mut tx, &headers, peer).await?;
    let (kind, user, session_hash, wallet, wallet_challenge_hash) =
        if let Some(link) = input.wallet_link {
            let session = lock_active_session(&mut tx, &headers)
                .await?
                .ok_or_else(signed_out)?;
            if session.method != "passkey"
                || session.wallet.is_some()
                || link.nonce.len() > 64
                || cookie(&headers, CHALLENGE).as_deref() != Some(&link.nonce)
            {
                return Err(invalid());
            }
            let link_hash = hash(&link.nonce);
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM login_challenges WHERE challenge_hash=$1
             AND wallet_address=$2 AND passkey_link_session=$3
             AND consumed_at IS NULL AND expires_at>NOW())",
            )
            .bind(&link_hash)
            .bind(&link.wallet)
            .bind(&session.digest)
            .fetch_one(&mut *tx)
            .await?;
            if !exists {
                return Err(invalid());
            }
            (
                "link_wallet",
                Some(session.user_id),
                Some(session.digest),
                Some(link.wallet),
                Some(link_hash),
            )
        } else {
            ("sign_in", None, None, None, None)
        };
    let (options, authentication) = webauthn
        .start_discoverable_authentication()
        .map_err(|_| invalid())?;
    let nonce = random();
    sqlx::query("INSERT INTO passkey_challenges
                   (challenge_hash,kind,user_id,session_hash,wallet,wallet_challenge_hash,state,client_hash,expires_at)
                 VALUES($1,$2,$3::uuid,$4,$5,$6,$7,$8,NOW()+INTERVAL '5 minutes')")
        .bind(hash(&nonce)).bind(kind).bind(user).bind(session_hash).bind(wallet).bind(wallet_challenge_hash)
        .bind(sqlx::types::Json(authentication)).bind(client).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(challenge_response(&state, &nonce, options, None))
}

#[derive(sqlx::FromRow)]
struct Authentication {
    user_id: Option<String>,
    session_hash: Option<String>,
    wallet: Option<String>,
    wallet_challenge_hash: Option<String>,
    state: sqlx::types::Json<DiscoverableAuthentication>,
}

async fn sign_in(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(credential): Json<PublicKeyCredential>,
) -> Result<Response> {
    let webauthn = configured(&state, &headers)?;
    let digest = hash(&nonce(&headers)?);
    let (handle, credential_id) = webauthn
        .identify_discoverable_authentication(&credential)
        .map_err(|_| invalid())?;
    let mut tx = state.pool.begin().await?;
    let session = lock_active_session(&mut tx, &headers).await?;
    let authentication: Authentication = sqlx::query_as(
        "SELECT user_id::text,session_hash,wallet,wallet_challenge_hash,state FROM passkey_challenges
          WHERE challenge_hash=$1 AND kind IN ('sign_in','link_wallet') AND expires_at>NOW() FOR UPDATE",
    ).bind(&digest).fetch_optional(&mut *tx).await?.ok_or_else(invalid)?;
    let (user_id, sqlx::types::Json(mut passkey)): (String, sqlx::types::Json<Passkey>) =
        sqlx::query_as(
            "SELECT user_id::text, credential FROM passkey_credentials
           WHERE user_handle=$1::uuid AND credential_id=$2 FOR UPDATE",
        )
        .bind(handle.to_string())
        .bind(credential_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(invalid)?;
    let valid = webauthn
        .finish_discoverable_authentication_v2(&credential, authentication.state.0, &passkey)
        .map_err(|_| invalid())?;
    if !valid.user_verified() {
        return Err(invalid());
    }
    if passkey.update_credential(&valid).ok_or_else(invalid)? {
        sqlx::query("UPDATE passkey_credentials SET credential=$2 WHERE credential_id=$1")
            .bind(credential_id)
            .bind(sqlx::types::Json(passkey))
            .execute(&mut *tx)
            .await?;
    }
    if let Some(link_hash) = authentication.wallet_challenge_hash {
        let session = session.ok_or_else(invalid)?;
        if authentication.user_id.as_deref() != Some(&user_id)
            || authentication.session_hash.as_deref() != Some(&session.digest)
            || session.user_id != user_id
            || session.method != "passkey"
            || session.wallet.is_some()
            || cookie(&headers, CHALLENGE)
                .map(|nonce| hash(&nonce))
                .as_deref()
                != Some(&link_hash)
        {
            return Err(invalid());
        }
        let approved = sqlx::query(
            "UPDATE login_challenges SET passkey_link_approved=TRUE
            WHERE challenge_hash=$1 AND wallet_address=$2 AND passkey_link_session=$3
              AND consumed_at IS NULL AND expires_at>NOW()",
        )
        .bind(link_hash)
        .bind(authentication.wallet)
        .bind(session.digest)
        .execute(&mut *tx)
        .await?;
        if approved.rows_affected() != 1 {
            return Err(invalid());
        }
        sqlx::query("DELETE FROM passkey_challenges WHERE challenge_hash=$1")
            .bind(&digest)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let mut response = StatusCode::NO_CONTENT.into_response();
        response
            .headers_mut()
            .insert(header::SET_COOKIE, set_cookie(COOKIE, "", 0, state.secure));
        return Ok(response);
    }
    finish(&state, &headers, tx, &digest, &user_id).await
}

async fn finish(
    state: &AuthState,
    headers: &HeaderMap,
    mut tx: Transaction<'_, Postgres>,
    digest: &str,
    user_id: &str,
) -> Result<Response> {
    sqlx::query("DELETE FROM passkey_challenges WHERE challenge_hash=$1")
        .bind(digest)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE users SET last_login_at=NOW() WHERE id=$1::uuid")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let token = start_session(
        &mut tx,
        headers,
        user_id,
        digest,
        SignInMethod::Passkey,
        None,
    )
    .await?;
    let user = load_user(&mut *tx, user_id).await?;
    tx.commit().await?;
    let mut response = session_response(state, user, &token);
    response
        .headers_mut()
        .append(header::SET_COOKIE, set_cookie(COOKIE, "", 0, state.secure));
    Ok(response)
}

/// Passkey mutations use origin checks and bounded credential payloads.
pub(crate) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/passkey/register/options", post(register_options))
        .route("/auth/passkey/register", post(register))
        .route("/auth/passkey/sign-in/options", post(sign_in_options))
        .route("/auth/passkey/sign-in", post(sign_in))
        .layer(DefaultBodyLimit::max(32 * 1024))
}
