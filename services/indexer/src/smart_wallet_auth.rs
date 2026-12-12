//! Shows the single on-chain smart wallet derived from a profile's passkey.
use crate::auth::{check_origin, current, signed_out, AuthError, AuthState, Result};
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use borsh::BorshDeserialize;
use serde::Serialize;
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_pubkey::Pubkey;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use std::{sync::Arc, time::Duration};
mod collateral;
pub(crate) mod enroll;
mod proof;
mod trading;

use webauthn_rs::prelude::{COSEAlgorithm, COSEKeyType, ECDSACurve, Passkey};

#[derive(Clone)]
pub(crate) struct SmartWalletAuth {
    pub(crate) program: Pubkey,
    pub(crate) exchange: Pubkey,
    pub(crate) rpc: Arc<RpcClient>,
    pub(crate) sponsor: Option<Arc<enroll::Sponsor>>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum WalletStatus {
    NoPasskey,
    UnsupportedPasskey,
    NotEnrolled,
    EnrollmentAvailable,
    Pending,
    Ready {
        authority: String,
        #[serde(rename = "falconEnabled")]
        falcon_enabled: bool,
    },
}

struct ProfileWallet {
    seed: [u8; 32],
    salt: [u8; 32],
    passkey: [u8; 33],
    config: Pubkey,
    bump: u8,
    authority: Pubkey,
}

impl ProfileWallet {
    /// Credential IDs survive profile merges. Deriving the salt from the
    /// credential yields the same wallet on another device without a DB mapping.
    fn derive(program: &Pubkey, credential_id: &[u8], passkey: [u8; 33]) -> Self {
        let mut salt = Sha256::new();
        salt.update(b"outcomia-wallet/profile-salt/v1");
        salt.update(credential_id);
        let salt: [u8; 32] = salt.finalize().into();
        let mut enrollment = Sha256::new();
        enrollment.update(b"outcomia-wallet/enrollment/v1");
        enrollment.update(salt);
        enrollment.update(passkey);
        let seed: [u8; 32] = enrollment.finalize().into();
        let (config, bump) = Pubkey::find_program_address(&[b"wallet", &seed[..]], program);
        let (authority, _) =
            Pubkey::find_program_address(&[b"authority", config.as_ref()], program);
        Self {
            seed,
            salt,
            passkey,
            config,
            bump,
            authority,
        }
    }

    /// The PDA, program owner and stored enrollment fields must all agree.
    fn check_config(&self, data: &[u8]) -> std::result::Result<WalletConfig, &'static str> {
        let discriminator = Sha256::digest(b"account:Wallet");
        let data = data
            .strip_prefix(&discriminator[..8])
            .ok_or("Wrong smart wallet account type")?;
        let config =
            WalletConfig::try_from_slice(data).map_err(|_| "Invalid smart wallet account")?;
        if config.seed != self.seed || config.passkey != self.passkey || config.bump != self.bump {
            return Err("Smart wallet does not match your profile passkey");
        }
        Ok(config)
    }
}

/// Borsh layout of the wallet program's Wallet account after its discriminator.
#[derive(BorshDeserialize)]
struct WalletConfig {
    seed: [u8; 32],
    passkey: [u8; 33],
    nonce: u64,
    session: Pubkey,
    session_expires_at: i64,
    bump: u8,
    falcon_key: Pubkey,
    _pending_falcon_key: Pubkey,
    _falcon_approval: [u8; 32],
}

fn compressed_key(passkey: &Passkey) -> Option<[u8; 33]> {
    let key = passkey.get_public_key();
    if key.type_ != COSEAlgorithm::ES256 {
        return None;
    }
    let COSEKeyType::EC_EC2(key) = &key.key else {
        return None;
    };
    if key.curve != ECDSACurve::SECP256R1 || key.x.len() != 32 || key.y.len() != 32 {
        return None;
    }
    let mut compressed = [0; 33];
    // A compressed P-256 point stores x and the parity of y.
    compressed[0] = 2 | (key.y[31] & 1);
    compressed[1..].copy_from_slice(&key.x);
    Some(compressed)
}

async fn status(State(state): State<AuthState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    check_origin(&state, &headers)?;
    let config = state.smart_wallet.as_ref().ok_or(AuthError(
        StatusCode::NOT_FOUND,
        "Mobile wallets are unavailable",
    ))?;
    let user = current(&state.pool, &headers)
        .await?
        .ok_or_else(signed_out)?;
    let credential = load_credential(&state, &user.id).await?;
    let status = match credential {
        None => WalletStatus::NoPasskey,
        Some(credential) => match compressed_key(&credential) {
            Some(key) => {
                let wallet =
                    ProfileWallet::derive(&config.program, credential.cred_id().as_slice(), key);
                let status = read_wallet(config, &wallet).await?;
                if matches!(status, WalletStatus::NotEnrolled) && config.sponsor.is_some() {
                    if enroll::pending(&state.pool, &config.rpc, &wallet.config).await? {
                        WalletStatus::Pending
                    } else {
                        WalletStatus::EnrollmentAvailable
                    }
                } else {
                    status
                }
            }
            None => WalletStatus::UnsupportedPasskey,
        },
    };
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(status)))
}

async fn load_credential(state: &AuthState, user_id: &str) -> Result<Option<Passkey>> {
    let credential: Option<sqlx::types::Json<Passkey>> =
        sqlx::query_scalar("SELECT credential FROM passkey_credentials WHERE user_id=$1::uuid")
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await?;
    Ok(credential.map(|sqlx::types::Json(credential)| credential))
}

async fn read_wallet(config: &SmartWalletAuth, wallet: &ProfileWallet) -> Result<WalletStatus> {
    let unavailable = || {
        AuthError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Unable to verify the mobile wallet",
        )
    };
    let account = tokio::time::timeout(
        Duration::from_secs(3),
        config
            .rpc
            .get_account_with_commitment(&wallet.config, CommitmentConfig::finalized()),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?
    .value;
    let Some(account) = account else {
        return Ok(WalletStatus::NotEnrolled);
    };
    if account.owner != config.program || account.executable {
        return Err(AuthError(
            StatusCode::CONFLICT,
            "Unexpected smart wallet account owner",
        ));
    }
    let verified = wallet
        .check_config(&account.data)
        .map_err(|message| AuthError(StatusCode::CONFLICT, message))?;
    Ok(WalletStatus::Ready {
        authority: wallet.authority.to_string(),
        falcon_enabled: verified.falcon_key != Pubkey::default(),
    })
}

pub(crate) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet", get(status))
        .merge(enroll::routes())
        .merge(collateral::routes())
        .merge(trading::routes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_distinct_addresses_from_the_profile_credential() {
        let program: Pubkey = "3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG"
            .parse()
            .unwrap();
        let wallet = ProfileWallet::derive(&program, &[7; 64], [2; 33]);
        let other = ProfileWallet::derive(&program, &[8; 64], [2; 33]);
        assert_ne!(wallet.config, other.config);
        assert_ne!(wallet.authority, other.authority);

        let mut account = Sha256::digest(b"account:Wallet")[..8].to_vec();
        account.extend_from_slice(&wallet.seed);
        account.extend_from_slice(&wallet.passkey);
        account.extend_from_slice(&[0; 48]); // nonce, session key, expiry
        account.push(wallet.bump);
        account.extend_from_slice(&[0; 96]); // Falcon key, pending key, approval
        assert_eq!(
            wallet.check_config(&account).unwrap().falcon_key,
            Pubkey::default()
        );
        assert!(other.check_config(&account).is_err());
        account[40] ^= 1; // replace one byte of the passkey
        assert!(wallet.check_config(&account).is_err());
        assert!(wallet.check_config(&account[..121]).is_err());
    }

    #[tokio::test]
    async fn reads_only_program_owned_finalized_wallets() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use serde_json::{json, Value};
        use solana_rpc_client_api::request::RpcRequest;

        fn mock(program: Pubkey, account: Value) -> SmartWalletAuth {
            let responses = [(
                RpcRequest::GetAccountInfo,
                json!({
                    "context": {"slot": 1},
                    "value": account,
                }),
            )]
            .into_iter()
            .collect();
            SmartWalletAuth {
                program,
                exchange: Pubkey::default(),
                rpc: Arc::new(RpcClient::new_mock_with_mocks("succeeds".into(), responses)),
                sponsor: None,
            }
        }

        let program = Pubkey::new_unique();
        let wallet = ProfileWallet::derive(&program, &[7; 64], [2; 33]);
        let missing = mock(program, Value::Null);
        assert!(matches!(
            read_wallet(&missing, &wallet).await.unwrap(),
            WalletStatus::NotEnrolled
        ));

        let mut account = Sha256::digest(b"account:Wallet")[..8].to_vec();
        account.extend_from_slice(&wallet.seed);
        account.extend_from_slice(&wallet.passkey);
        account.extend_from_slice(&[0; 48]);
        account.push(wallet.bump);
        account.extend_from_slice(&[8; 32]); // Falcon enabled.
        account.extend_from_slice(&[0; 64]);
        let mut response = json!({
            "data": [STANDARD.encode(account), "base64"],
            "owner": program.to_string(),
            "executable": false,
            "lamports": 1000000,
            "rentEpoch": 0,
        });
        let ready = read_wallet(&mock(program, response.clone()), &wallet)
            .await
            .unwrap();
        match ready {
            WalletStatus::Ready {
                authority,
                falcon_enabled,
            } => {
                assert_eq!(authority, wallet.authority.to_string());
                assert!(falcon_enabled);
            }
            _ => panic!("expected a verified wallet"),
        }
        response["owner"] = Pubkey::new_unique().to_string().into();
        let err = read_wallet(&mock(program, response), &wallet)
            .await
            .err()
            .unwrap();
        assert_eq!(err.0, StatusCode::CONFLICT);
    }
}
