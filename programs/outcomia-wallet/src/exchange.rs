//! Calls the existing Outcomia program with the wallet authority as its first
//! signer. The two explicit allowlists define every CPI exposed by the wallet.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::invoke_signed,
    },
};
use solana_sha256_hasher::{hash, hashv};

use crate::{WalletError, AUTHORITY_SEED};

pub(crate) const OUTCOMIA_ID: Pubkey = pubkey!("AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL");

struct Operation {
    name: &'static str,
    bytes: usize,
    /// Number of accounts including the PDA authority which is always first.
    accounts: usize,
}

const TRADE: &[Operation] = &[
    Operation {
        name: "initialize_prediction_position",
        bytes: 8,
        accounts: 4,
    },
    Operation {
        name: "place_shared_order",
        bytes: 34,
        accounts: 12,
    },
    Operation {
        name: "cancel_shared_order",
        bytes: 8,
        accounts: 12,
    },
    Operation {
        name: "match_shared_order",
        bytes: 28,
        accounts: 15,
    },
    Operation {
        name: "match_shared_complement",
        bytes: 28,
        accounts: 19,
    },
];
const SETUP: &[Operation] = &[
    Operation {
        name: "initialize_asset_balance",
        bytes: 8,
        accounts: 7,
    },
    Operation {
        name: "initialize_prediction_position",
        bytes: 8,
        accounts: 4,
    },
    Operation {
        name: "deposit_asset",
        bytes: 16,
        accounts: 7,
    },
    Operation {
        name: "redeem_prediction",
        bytes: 24,
        accounts: 10,
    },
];
const WITHDRAW: Operation = Operation {
    name: "withdraw_asset",
    bytes: 16,
    accounts: 7,
};

fn discriminator(name: &str) -> [u8; 8] {
    hashv(&[b"global:", name.as_bytes()]).to_bytes()[..8]
        .try_into()
        .unwrap()
}

/// Hashes exact setup instruction bytes and the ordered account addresses.
pub fn setup_payload<'info>(
    data: &[u8],
    accounts: impl Iterator<Item = &'info Pubkey>,
) -> [u8; 32] {
    let mut payload = hash(data).to_bytes();
    for account in accounts {
        payload = hashv(&[&payload, account.as_ref()]).to_bytes();
    }
    payload
}

pub(crate) fn verify_setup(data: &[u8], others: usize) -> Result<()> {
    verify_operation(SETUP, data, others)
}

/// Both collateral setup instructions take six accounts after the owner.
pub(crate) const FUNDING_ACCOUNTS: usize = 6;

pub(crate) fn verify_trade_funding(funding: &[Vec<u8>], accounts: usize) -> Result<()> {
    let deposit = match funding {
        [deposit] => deposit,
        [init, deposit]
            if init.as_slice() == discriminator("initialize_asset_balance").as_slice() =>
        {
            deposit
        }
        _ => return err!(WalletError::OperationUnavailable),
    };
    require!(
        accounts == funding.len() * FUNDING_ACCOUNTS
            && deposit.len() == 16
            && deposit[..8] == discriminator("deposit_asset"),
        WalletError::OperationUnavailable
    );
    require!(deposit[8..] != [0; 8], WalletError::InvalidAmount);
    Ok(())
}

pub(crate) fn verify_trade(data: &[u8], others: usize) -> Result<()> {
    verify_operation(TRADE, data, others)?;
    // Session trading is for binary prediction books, not the spot engine.
    // Cancel derives its market from the order and only releases locked funds.
    if data.len() > 8 {
        require!(matches!(data[8], 1 | 2), WalletError::OperationUnavailable);
    }
    Ok(())
}

fn verify_operation(operations: &[Operation], data: &[u8], others: usize) -> Result<()> {
    require!(
        operations.iter().any(|op| data.len() == op.bytes
            && others + 1 == op.accounts
            && data[..8] == discriminator(op.name)),
        WalletError::OperationUnavailable
    );
    Ok(())
}

pub(crate) fn withdrawal_data(amount: u64) -> Vec<u8> {
    let mut data = Vec::with_capacity(WITHDRAW.bytes);
    data.extend_from_slice(&discriminator(WITHDRAW.name));
    data.extend_from_slice(&amount.to_le_bytes());
    data
}

/// The authority is a system-owned PDA so the original payer constraints can
/// debit its lamports for rent. No other supplied account gains signer rights.
pub(crate) fn invoke<'info>(
    wallet: &Pubkey,
    bump: u8,
    authority: AccountInfo<'info>,
    target: AccountInfo<'info>,
    others: &[AccountInfo<'info>],
    data: Vec<u8>,
) -> Result<()> {
    let mut accounts = Vec::with_capacity(others.len() + 1);
    accounts.push(AccountMeta::new(*authority.key, true));
    accounts.extend(others.iter().map(|account| {
        if account.is_writable {
            AccountMeta::new(*account.key, false)
        } else {
            AccountMeta::new_readonly(*account.key, false)
        }
    }));
    let instruction = Instruction {
        program_id: OUTCOMIA_ID,
        accounts,
        data,
    };
    let mut infos = Vec::with_capacity(others.len() + 2);
    infos.push(authority);
    infos.extend_from_slice(others);
    infos.push(target);
    invoke_signed(
        &instruction,
        &infos,
        &[&[AUTHORITY_SEED, wallet.as_ref(), &[bump]]],
    )?;
    Ok(())
}
