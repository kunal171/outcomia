//! Optional Falcon-512 approvals for a wallet. A proof is staged separately
//! so a legacy Solana transaction never needs to carry both signatures.

use anchor_lang::prelude::*;
use solana_falcon512::{
    Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature, FALCON_512_PREPARED_PUBKEY_LEN,
};
use solana_sha256_hasher::hashv;

pub const FALCON_KEY_BYTES: usize = solana_falcon512::FALCON_512_PUBKEY_LEN;
pub const FALCON_SIGNATURE_BYTES: usize = solana_falcon512::FALCON_512_SIGNATURE_LEN;
pub(crate) const FALCON_KEY_SEED: &[u8] = b"falcon-key";

/// Stored immutable so a wallet can bind the address to one exact public key.
#[account]
#[derive(InitSpace)]
pub struct FalconKey {
    pub prepared: [u8; FALCON_512_PREPARED_PUBKEY_LEN],
}

/// Separate domain for the Falcon signer. The challenge already binds action,
/// wallet, deployment, nonce and expiry. Including the immutable key address
/// also makes enablement a proof of possession of that specific key.
pub fn falcon_message(key: &Pubkey, challenge: &[u8; 32]) -> [u8; 32] {
    hashv(&[b"outcomia-wallet/falcon512/v1", key.as_ref(), challenge]).to_bytes()
}

impl FalconKey {
    /// Validate the original wire encoding and do the NTT once at registration.
    pub(crate) fn set_key(&mut self, wire: &[u8; FALCON_KEY_BYTES]) -> Result<()> {
        let prepared = Falcon512Pubkey::<false>::from_ref(wire).try_prepare_pubkey()?;
        self.prepared.copy_from_slice(prepared.as_bytes().as_ref());
        Ok(())
    }

    pub(crate) fn verifies(
        &self,
        signature: &[u8; FALCON_SIGNATURE_BYTES],
        message: &[u8; 32],
    ) -> bool {
        let prepared = Falcon512PreparedPubkey::<false>::from_bytes(self.prepared);
        Falcon512Signature::from_ref(signature).verify_with_prepared(message, &prepared)
    }
}
