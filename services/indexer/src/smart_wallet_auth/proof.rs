//! Validates a passkey assertion against an exact on-chain wallet action.
use super::ProfileWallet;
use crate::auth::{AuthError, Result};
use axum::http::StatusCode;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use borsh::BorshSerialize;
use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

pub(super) const ORIGIN: &str = "https://outcomia.xyz";
pub(super) const APPROVAL_SECONDS: i64 = 90;
const RP_ID: &str = "outcomia.xyz";
const P256_PROGRAM: Pubkey = Pubkey::from_str_const("Secp256r1SigVerify1111111111111111111111111");
pub(super) const INSTRUCTIONS_SYSVAR: Pubkey =
    Pubkey::from_str_const("Sysvar1nstructions1111111111111111111111111");
pub(super) const SYSTEM_PROGRAM: Pubkey = Pubkey::new_from_array([0; 32]);

fn invalid() -> AuthError {
    AuthError(
        StatusCode::BAD_REQUEST,
        "Invalid or expired wallet approval",
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Proof {
    expires_at: i64,
    client_data_json: String,
    authenticator_data: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientData<'a> {
    #[serde(rename = "type")]
    ceremony: &'a str,
    challenge: &'a str,
    origin: &'a str,
    #[serde(default)]
    cross_origin: bool,
    #[serde(default)]
    top_origin: Option<&'a str>,
}

#[derive(BorshSerialize)]
struct Enrollment {
    salt: [u8; 32],
    key: [u8; 33],
    approval: VerifiedApproval,
}

#[derive(BorshSerialize)]
pub(super) struct VerifiedApproval {
    expires_at: i64,
    client_data_json: Vec<u8>,
    authenticator_data: [u8; 37],
}

#[derive(Clone, Copy)]
pub(super) struct WalletAction {
    pub(super) nonce: u64,
    pub(super) kind: u8,
    pub(super) payload: [u8; 32],
}

impl Proof {
    /// Checks the signed intent locally before the sponsor prepares an RPC transaction.
    pub(super) fn instructions(
        self,
        program: Pubkey,
        wallet: &ProfileWallet,
        payer: Pubkey,
        now: i64,
    ) -> Result<[Instruction; 2]> {
        let action = WalletAction {
            nonce: 0,
            kind: 0,
            payload: wallet.seed,
        };
        let (verification, approval) = self.verify(program, wallet, action, now)?;
        let mut data = Sha256::digest(b"global:initialize_wallet")[..8].to_vec();
        let enrollment = Enrollment {
            salt: wallet.salt,
            key: wallet.passkey,
            approval,
        };
        enrollment.serialize(&mut data).map_err(|_| {
            AuthError(
                StatusCode::SERVICE_UNAVAILABLE,
                "Unable to serialize wallet enrollment",
            )
        })?;
        let initialize = Instruction {
            program_id: program,
            accounts: vec![
                AccountMeta::new(payer, true),
                AccountMeta::new(wallet.config, false),
                AccountMeta::new_readonly(INSTRUCTIONS_SYSVAR, false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM, false),
            ],
            data,
        };
        Ok([verification, initialize])
    }
    pub(super) fn verify(
        self,
        program: Pubkey,
        wallet: &ProfileWallet,
        action: WalletAction,
        now: i64,
    ) -> Result<(Instruction, VerifiedApproval)> {
        if self.expires_at <= now || self.expires_at > now + APPROVAL_SECONDS {
            return Err(invalid());
        }
        let client_json = URL_SAFE_NO_PAD
            .decode(self.client_data_json)
            .map_err(|_| invalid())?;
        let authenticator_data: [u8; 37] = URL_SAFE_NO_PAD
            .decode(self.authenticator_data)
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?;
        let raw = URL_SAFE_NO_PAD
            .decode(self.signature)
            .map_err(|_| invalid())?;
        let client: ClientData<'_> = serde_json::from_slice(&client_json).map_err(|_| invalid())?;
        let expected = challenge(program, wallet, self.expires_at, action);
        let flags = authenticator_data[32];
        if client_json.len() > 384
            || client.ceremony != "webauthn.get"
            || client.origin != ORIGIN
            || client.cross_origin
            || client.top_origin.is_some()
            || client.challenge != URL_SAFE_NO_PAD.encode(expected)
            || authenticator_data[..32] != Sha256::digest(RP_ID)[..]
            || flags & 5 != 5
            || flags & 0xc0 != 0
        {
            return Err(invalid());
        }
        let signature = Signature::from_slice(&raw).map_err(|_| invalid())?;
        if signature.normalize_s() != signature {
            return Err(invalid());
        }
        let message = [authenticator_data.as_slice(), &Sha256::digest(&client_json)].concat();
        let key = VerifyingKey::from_sec1_bytes(&wallet.passkey).map_err(|_| invalid())?;
        key.verify(&message, &signature).map_err(|_| invalid())?;

        // P-256 inline offsets: 33-byte key, 64-byte signature and 69-byte assertion.
        let mut data = vec![
            1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255,
        ];
        data.extend_from_slice(&wallet.passkey);
        data.extend_from_slice(&raw);
        data.extend_from_slice(&message);
        let verification = Instruction {
            program_id: P256_PROGRAM,
            accounts: vec![],
            data,
        };

        Ok((
            verification,
            VerifiedApproval {
                expires_at: self.expires_at,
                client_data_json: client_json,
                authenticator_data,
            },
        ))
    }
}

fn challenge(
    program: Pubkey,
    wallet: &ProfileWallet,
    expires_at: i64,
    action: WalletAction,
) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(b"outcomia-wallet/webauthn-p256/v1");
    digest.update(program.as_ref());
    digest.update(wallet.config.as_ref());
    digest.update(action.nonce.to_le_bytes());
    digest.update(expires_at.to_le_bytes());
    digest.update([action.kind]);
    digest.update(action.payload);
    digest.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{signature::Signer as P256Signer, SigningKey};

    /// A synthetic authenticator signs the same bytes a browser produces.
    fn proof_for(wallet: &ProfileWallet, program: Pubkey, key: &SigningKey) -> Proof {
        let expires_at = 60;
        let client_data = serde_json::json!({
            "type": "webauthn.get",
            "origin": ORIGIN,
            "crossOrigin": false,
            "challenge": URL_SAFE_NO_PAD.encode(challenge(program, wallet, expires_at, WalletAction { nonce: 0, kind: 0, payload: wallet.seed })),
        })
        .to_string();
        let mut auth_data = [0u8; 37];
        auth_data[..32].copy_from_slice(&Sha256::digest(RP_ID));
        auth_data[32] = 5; // User presence and verification.
        let signed = [auth_data.as_slice(), &Sha256::digest(&client_data)].concat();
        let signature: Signature = key.sign(&signed);
        Proof {
            expires_at,
            client_data_json: URL_SAFE_NO_PAD.encode(client_data),
            authenticator_data: URL_SAFE_NO_PAD.encode(auth_data),
            signature: URL_SAFE_NO_PAD.encode(signature.normalize_s().to_bytes()),
        }
    }

    #[test]
    fn enrollment_proof_only_authorizes_its_own_wallet() {
        let signing_key = SigningKey::from_slice(&[7; 32]).unwrap();
        let key = signing_key.verifying_key().to_sec1_point(true);
        let program = Pubkey::new_unique();
        let first = ProfileWallet::derive(&program, b"first", key.as_bytes().try_into().unwrap());
        let second = ProfileWallet::derive(&program, b"second", key.as_bytes().try_into().unwrap());
        let payer = Pubkey::new_unique();
        let instructions = proof_for(&first, program, &signing_key)
            .instructions(program, &first, payer, 10)
            .unwrap();
        assert_eq!(instructions[0].program_id, P256_PROGRAM);
        assert!(instructions[0].accounts.is_empty());
        assert_eq!(instructions[1].program_id, program);
        assert_eq!(instructions[1].accounts[0], AccountMeta::new(payer, true));
        assert_eq!(
            instructions[1].accounts[1],
            AccountMeta::new(first.config, false)
        );
        assert!(proof_for(&first, program, &signing_key)
            .instructions(program, &second, payer, 10)
            .is_err());
        assert!(proof_for(&first, program, &signing_key)
            .instructions(program, &first, payer, 60)
            .is_err());
    }
}
