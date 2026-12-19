//! Prepares a passkey-approved redemption of free contracts on a final public binary market.
use super::*;
use crate::account_data::decode_account;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Redeem {
    #[serde(default)]
    mint: CollateralMint,
    market: String,
    yes: String,
    no: String,
}

fn invalid_claim() -> AuthError {
    AuthError(
        StatusCode::BAD_REQUEST,
        "Enter a claim for available winning contracts",
    )
}

fn atoms(value: &Value, name: &str) -> Result<u64> {
    value[name]
        .as_str()
        .and_then(|value| value.parse().ok())
        .ok_or_else(unavailable)
}

fn checked_payout(market: &Value, position: &Value, yes: u64, no: u64) -> Result<()> {
    if yes > atoms(position, "yesFree")? || no > atoms(position, "noFree")? {
        return Err(invalid_claim());
    }
    let payout = u128::from(atoms(market, "payoutPerContract")?);
    let outcome = &market["finalOutcome"];
    let amount = if outcome.get("yes").is_some() {
        u128::from(yes) * payout
    } else if outcome.get("no").is_some() {
        u128::from(no) * payout
    } else if outcome.get("invalid").is_some() {
        (u128::from(yes) + u128::from(no)) * (payout / 2)
    } else {
        return Err(conflict("The market has no final outcome"));
    };
    if amount == 0 || amount > u128::from(u64::MAX) {
        return Err(invalid_claim());
    }
    Ok(())
}

async fn prepare(
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    request: Redeem,
) -> Result<(Plan, u64, i64)> {
    let market = request
        .market
        .parse::<Pubkey>()
        .map_err(|_| invalid_claim())?;
    let yes = request.yes.parse::<u64>().map_err(|_| invalid_claim())?;
    let no = request.no.parse::<u64>().map_err(|_| invalid_claim())?;
    let position = Pubkey::find_program_address(
        &[
            b"prediction_position",
            market.as_ref(),
            wallet.authority.as_ref(),
        ],
        &config.exchange,
    )
    .0;
    let accounts = Accounts::derive(&config.exchange, &wallet.authority, request.mint);
    let addresses = [wallet.config, market, position, accounts.ledger];
    let (snapshot, now) = tokio::try_join!(
        within(
            config
                .rpc
                .get_multiple_accounts_with_commitment(&addresses, CommitmentConfig::finalized(),)
        ),
        chain_time(&config.rpc),
    )?;
    let [settings, market_account, position_account, ledger] = snapshot.value.as_slice() else {
        return Err(unavailable());
    };
    let settings = settings
        .as_ref()
        .filter(|row| row.owner == config.program && !row.executable)
        .ok_or(conflict("Create your mobile wallet first"))?;
    let settings = wallet.check_config(&settings.data).map_err(conflict)?;
    if settings.falcon_key != Pubkey::default() {
        return Err(conflict(
            "This wallet requires Falcon-512 approval as well as a passkey",
        ));
    }

    let market_account = market_account
        .as_ref()
        .filter(|row| row.owner == config.exchange && !row.executable)
        .ok_or(conflict("The binary market is unavailable"))?;
    let id = market_account
        .data
        .get(8..40)
        .ok_or(conflict("Invalid binary market account"))?;
    let (kind, market_data) = decode_account(&market_account.data).map_err(|_| unavailable())?;
    let canonical = Pubkey::find_program_address(&[b"prediction_market", id], &config.exchange).0;
    if kind != "PredictionMarket"
        || canonical != market
        || market_data["collateralMint"]
            .as_str()
            .and_then(|key| key.parse().ok())
            != Some(accounts.mint)
    {
        return Err(conflict(
            "Mobile claims require a public binary market with matching collateral",
        ));
    }
    if market_data["status"].get("resolved").is_none() {
        return Err(conflict("The market outcome must be final before claiming"));
    }

    let position_account = position_account
        .as_ref()
        .filter(|row| row.owner == config.exchange && !row.executable)
        .ok_or(conflict("No mobile wallet position for this market"))?;
    let (kind, position_data) =
        decode_account(&position_account.data).map_err(|_| unavailable())?;
    let owns_position = position_data["owner"]
        .as_str()
        .and_then(|owner| owner.parse().ok())
        == Some(wallet.authority);
    let in_market = position_data["market"]
        .as_str()
        .and_then(|key| key.parse().ok())
        == Some(market);
    if kind != "PredictionPosition" || !owns_position || !in_market {
        return Err(conflict(
            "This market position does not belong to your mobile wallet",
        ));
    }
    if ledger
        .as_ref()
        .is_none_or(|row| row.owner != config.exchange || row.executable)
    {
        return Err(conflict("Set up your trading balance before claiming"));
    }
    checked_payout(&market_data, &position_data, yes, no)?;
    let market_vault = Pubkey::find_program_address(
        &[b"vault", market.as_ref(), accounts.mint.as_ref()],
        &config.exchange,
    )
    .0;
    if market_data["collateralVault"]
        .as_str()
        .and_then(|key| key.parse().ok())
        != Some(market_vault)
    {
        return Err(conflict("Unexpected market vault"));
    }
    let market_authority =
        Pubkey::find_program_address(&[b"vault-authority", market.as_ref()], &config.exchange).0;
    let mut bytes = discriminator("global:redeem_prediction").to_vec();
    bytes.extend_from_slice(&yes.to_le_bytes());
    bytes.extend_from_slice(&no.to_le_bytes());
    let plan = Plan {
        bytes,
        accounts: vec![
            AccountMeta::new(market, false),
            AccountMeta::new(position, false),
            AccountMeta::new_readonly(accounts.mint, false),
            AccountMeta::new(accounts.ledger, false),
            AccountMeta::new_readonly(accounts.vault_owner, false),
            AccountMeta::new(accounts.vault, false),
            AccountMeta::new_readonly(market_authority, false),
            AccountMeta::new(market_vault, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
    };
    Ok((plan, settings.nonce, now))
}

async fn options(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<Redeem>,
) -> Result<impl IntoResponse> {
    let (config, wallet, credential_id) = profile(&state, &headers).await?;
    available(config).ok_or_else(unavailable)?;
    let (plan, nonce, now) = prepare(config, &wallet, request).await?;
    if pending(&state.pool, config, &wallet, nonce).await? {
        return Err(conflict("A mobile wallet update is still pending"));
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(ApprovalOptions {
            program: config.program.to_string(),
            wallet: wallet.config.to_string(),
            credential_id,
            compressed_key: URL_SAFE_NO_PAD.encode(wallet.passkey),
            payload: URL_SAFE_NO_PAD.encode(plan.action(nonce).payload),
            nonce: nonce.to_string(),
            expires_at: now + APPROVAL_SECONDS,
        }),
    ))
}

#[derive(Deserialize)]
struct Submit {
    #[serde(flatten)]
    request: Redeem,
    proof: Proof,
}

async fn submit(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<Submit>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let limit = available(config).ok_or_else(unavailable)?;
    let (plan, nonce, now) = prepare(config, &wallet, input.request).await?;
    let (verify, approval) =
        input
            .proof
            .verify(config.program, &wallet, plan.action(nonce), now)?;
    let redeem = plan.instruction(config, &wallet, approval)?;
    let signature = submit_sponsored(&state, config, &wallet, nonce, vec![verify, redeem], limit)
        .await?
        .ok_or(conflict(
            "A mobile wallet update is still pending. Check your balance before trying again.",
        ))?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "signature": signature })),
    ))
}

pub(super) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet/redeem/options", post(options))
        .route("/auth/smart-wallet/redeem", post(submit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_only_available_winning_or_invalid_contracts() {
        let position =
            serde_json::json!({"yesFree":"2","noFree":"3","yesLocked":"9","noLocked":"9"});
        let mut market =
            serde_json::json!({"payoutPerContract":"1000000","finalOutcome":{"yes":{}}});
        assert!(checked_payout(&market, &position, 2, 3).is_ok());
        assert!(checked_payout(&market, &position, 0, 3).is_err());
        assert!(checked_payout(&market, &position, 3, 0).is_err());
        market["finalOutcome"] = serde_json::json!({"no":{}});
        assert!(checked_payout(&market, &position, 0, 3).is_ok());
        market["finalOutcome"] = serde_json::json!({"invalid":{}});
        assert!(checked_payout(&market, &position, 2, 0).is_ok());
        market["payoutPerContract"] = serde_json::json!("18446744073709551614");
        assert!(checked_payout(&market, &position, 2, 3).is_err());
    }
}
