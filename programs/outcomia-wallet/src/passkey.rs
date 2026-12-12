//! WebAuthn assertion binding. Signature verification itself runs in Solana's
//! secp256r1 precompile. The wallet checks what that signature authorized.

use anchor_lang::{prelude::*, solana_program::instruction::Instruction};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Deserialize;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use solana_sha256_hasher::{hash, hashv};

use crate::WalletError;

const RP_ID: &str = "outcomia.xyz";
const ORIGIN: &str = "https://outcomia.xyz";
const P256_PROGRAM: Pubkey = pubkey!("Secp256r1SigVerify1111111111111111111111111");
const MAX_CLIENT_DATA: usize = 384;
const AUTH_DATA_BYTES: usize = 37;
const AUTH_MESSAGE_BYTES: usize = AUTH_DATA_BYTES + 32;
pub(crate) const APPROVAL_LIFETIME_SECONDS: i64 = 120;

/// Cryptography changes must use a different domain. An existing PDA's seeds
/// do not depend on the verification format used after enrollment.
const CHALLENGE_DOMAIN: &[u8] = b"outcomia-wallet/webauthn-p256/v1";

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct PasskeyApproval {
    pub expires_at: i64,
    /// Exact bytes signed by WebAuthn, including the browser's JSON formatting.
    pub client_data_json: Vec<u8>,
    /// RP ID hash, flags and authenticator counter without assertion extensions.
    pub authenticator_data: [u8; AUTH_DATA_BYTES],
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

/// WebAuthn receives these 32 bytes as its challenge. Fixed-width fields and
/// an action-specific payload digest prevent ambiguity between approvals.
pub fn challenge(
    wallet: &Pubkey,
    nonce: u64,
    expires_at: i64,
    action: u8,
    payload: &[u8; 32],
) -> [u8; 32] {
    hashv(&[
        CHALLENGE_DOMAIN,
        crate::ID.as_ref(),
        wallet.as_ref(),
        &nonce.to_le_bytes(),
        &expires_at.to_le_bytes(),
        &[action],
        payload,
    ])
    .to_bytes()
}

impl PasskeyApproval {
    /// Verifies that the preceding, top-level P-256 instruction checked this
    /// wallet key and the exact assertion corresponding to the expected action.
    pub(crate) fn verify(
        &self,
        instructions: &AccountInfo<'_>,
        key: &[u8; 33],
        expected: &[u8; 32],
        now: i64,
    ) -> Result<()> {
        require!(
            now < self.expires_at
                && self.expires_at <= now.saturating_add(APPROVAL_LIFETIME_SECONDS),
            WalletError::ApprovalExpired
        );
        let message = self.signed_message(expected)?;
        let current = load_current_index_checked(instructions)?;
        require!(current > 0, WalletError::MissingPrecompile);
        require_keys_eq!(
            load_instruction_at_checked(usize::from(current), instructions)?.program_id,
            crate::ID,
            WalletError::MissingPrecompile
        );
        let previous = load_instruction_at_checked(usize::from(current - 1), instructions)?;
        require!(
            verified_assertion(&previous, key, &message),
            WalletError::MissingPrecompile
        );
        Ok(())
    }

    fn signed_message(&self, expected: &[u8; 32]) -> Result<[u8; AUTH_MESSAGE_BYTES]> {
        require!(
            self.client_data_json.len() <= MAX_CLIENT_DATA,
            WalletError::InvalidAssertion
        );
        let client: ClientData<'_> = serde_json::from_slice(&self.client_data_json)
            .map_err(|_| error!(WalletError::InvalidAssertion))?;
        let mut challenge_text = [0u8; 43];
        URL_SAFE_NO_PAD
            .encode_slice(expected, &mut challenge_text)
            .map_err(|_| error!(WalletError::InvalidAssertion))?;
        require!(
            client.ceremony == "webauthn.get"
                && client.origin == ORIGIN
                && !client.cross_origin
                && client.top_origin.is_none()
                && client.challenge.as_bytes() == challenge_text,
            WalletError::InvalidAssertion
        );
        let flags = self.authenticator_data[32];
        // Require user presence and verification. Assertion extensions and
        // attestation bytes have no place in this fixed-length assertion.
        require!(
            self.authenticator_data[..32] == hash(RP_ID.as_bytes()).to_bytes()
                && flags & 0x05 == 0x05
                && flags & 0xc0 == 0,
            WalletError::InvalidAssertion
        );
        let mut signed = [0u8; AUTH_MESSAGE_BYTES];
        signed[..AUTH_DATA_BYTES].copy_from_slice(&self.authenticator_data);
        signed[AUTH_DATA_BYTES..].copy_from_slice(hash(&self.client_data_json).as_ref());
        Ok(signed)
    }
}

/// Accept exactly one signature whose offsets refer to bytes in this
/// precompile instruction. The signature occupies bytes 49 through 112.
fn verified_assertion(instruction: &Instruction, key: &[u8; 33], message: &[u8; 69]) -> bool {
    // Signature offset/ix, key offset/ix, message offset/size/ix, LE.
    const HEADER: [u8; 16] = [
        1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255,
    ];
    let data = &instruction.data;
    instruction.program_id == P256_PROGRAM
        && instruction.accounts.is_empty()
        && data.len() == 182
        && data[..16] == HEADER
        && data[16..49] == key[..]
        && data[113..] == message[..]
}
