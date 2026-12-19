//! Withdraws approved collateral to the canonical SPL account of the approved recipient.
use super::*;

const WITHDRAW_EXCHANGE: u8 = 4;
const WITHDRAW_WALLET: u8 = 7;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    Wallet,
    Trading,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Withdraw {
    #[serde(default)]
    mint: CollateralMint,
    amount_atoms: String,
    recipient: String,
    source: Source,
}

struct Withdrawal {
    accounts: Accounts,
    destination: Pubkey,
    recipient: Pubkey,
    amount: u64,
    source: Source,
    create_destination: bool,
    create_wallet_token: bool,
}

fn invalid_recipient() -> AuthError {
    AuthError(
        StatusCode::BAD_REQUEST,
        "Enter a Solana wallet address for the recipient",
    )
}

fn within_available(amount: &str, available: u64) -> Result<u64> {
    amount
        .parse::<u64>()
        .ok()
        .filter(|amount| (1..=available).contains(amount))
        .ok_or(AuthError(
            StatusCode::BAD_REQUEST,
            "Enter an amount within the available balance",
        ))
}

impl Withdrawal {
    async fn prepare(
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        request: Withdraw,
    ) -> Result<(Self, u64, i64)> {
        let recipient: Pubkey = request.recipient.parse().map_err(|_| invalid_recipient())?;
        if recipient == Pubkey::default()
            || recipient == wallet.authority
            || !recipient.is_on_curve()
        {
            return Err(invalid_recipient());
        }
        let destination = associated_token_address(&recipient, request.mint.key());
        let accounts = Accounts::derive(&config.exchange, &wallet.authority, request.mint);
        let (snapshot, now, destination_account) = tokio::try_join!(
            snapshot(config, wallet, &accounts),
            chain_time(&config.rpc),
            within(
                config
                    .rpc
                    .get_account_with_commitment(&destination, CommitmentConfig::finalized())
            ),
        )?;
        if snapshot.hybrid {
            return Err(conflict(
                "This wallet requires Falcon-512 approval as well as a passkey",
            ));
        }
        let tradable = match request.source {
            Source::Wallet => snapshot.tokens,
            Source::Trading => snapshot.ledger.as_ref().map_or(0, |ledger| ledger.free),
        };
        let amount = within_available(&request.amount_atoms, tradable)?;
        if matches!(snapshot.token_state, Some(state) if state != 1) {
            return Err(conflict("Your mobile wallet token account is unavailable"));
        }
        let create_wallet_token = snapshot.token_state.is_none();
        // A system-owned empty account can be prefunded before account creation.
        let create_destination = match destination_account.value {
            None => true,
            Some(row) if row.owner == SYSTEM_PROGRAM && row.data.is_empty() => true,
            Some(row)
                if row.owner == TOKEN
                    && !row.executable
                    && row.data.len() == TOKEN_ACCOUNT_BYTES
                    && row.data[..32] == request.mint.key().to_bytes()
                    && row.data[32..64] == recipient.to_bytes()
                    && row.data[108] == 1 =>
            {
                false
            }
            Some(_) => return Err(conflict("The recipient's token account is unavailable")),
        };
        Ok((
            Self {
                accounts,
                destination,
                recipient,
                amount,
                source: request.source,
                create_destination,
                create_wallet_token,
            },
            snapshot.nonce,
            now,
        ))
    }

    /// The on-chain challenge binds the mint, token account, owner, amount and source.
    fn action(&self, nonce: u64) -> WalletAction {
        let mut digest = Sha256::new();
        digest.update(self.accounts.mint.as_ref());
        digest.update(self.destination.as_ref());
        digest.update(self.recipient.as_ref());
        digest.update(self.amount.to_le_bytes());
        WalletAction {
            nonce,
            kind: match self.source {
                Source::Wallet => WITHDRAW_WALLET,
                Source::Trading => WITHDRAW_EXCHANGE,
            },
            payload: digest.finalize().into(),
        }
    }

    async fn instructions(
        self,
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        verification: Instruction,
        approval: VerifiedApproval,
    ) -> Result<Vec<Instruction>> {
        let sponsor = config
            .sponsor
            .as_ref()
            .ok_or_else(unavailable)?
            .key
            .pubkey();
        let mut instructions = Vec::new();
        let count = u64::from(self.create_wallet_token) + u64::from(self.create_destination);
        if count > 0 {
            let rent = within(
                config
                    .rpc
                    .get_minimum_balance_for_rent_exemption(TOKEN_ACCOUNT_BYTES),
            )
            .await?;
            if rent.saturating_mul(count) > MAX_RENT_LAMPORTS {
                return Err(unavailable());
            }
        }
        if self.create_wallet_token {
            instructions.push(create_associated_token_account(
                sponsor,
                wallet.authority,
                self.accounts.source,
                self.accounts.mint,
            ));
        }
        if self.create_destination {
            instructions.push(create_associated_token_account(
                sponsor,
                self.recipient,
                self.destination,
                self.accounts.mint,
            ));
        }
        instructions.push(verification);
        instructions.push(self.instruction(config, wallet, approval)?);
        Ok(instructions)
    }

    fn instruction(
        self,
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        approval: VerifiedApproval,
    ) -> Result<Instruction> {
        #[derive(BorshSerialize)]
        struct Args {
            amount: u64,
            from_exchange: bool,
            approval: VerifiedApproval,
        }
        let mut data = discriminator("global:withdraw").to_vec();
        Args {
            amount: self.amount,
            from_exchange: matches!(self.source, Source::Trading),
            approval,
        }
        .serialize(&mut data)
        .map_err(|_| unavailable())?;
        Ok(Instruction {
            program_id: config.program,
            accounts: vec![
                AccountMeta::new(wallet.config, false),
                AccountMeta::new(wallet.authority, false),
                AccountMeta::new_readonly(config.exchange, false),
                AccountMeta::new(self.accounts.ledger, false),
                AccountMeta::new_readonly(self.accounts.mint, false),
                AccountMeta::new(self.accounts.source, false),
                AccountMeta::new(self.destination, false),
                AccountMeta::new_readonly(self.accounts.vault_owner, false),
                AccountMeta::new(self.accounts.vault, false),
                AccountMeta::new_readonly(INSTRUCTIONS_SYSVAR, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data,
        })
    }
}

/// SPL Associated Token Account CreateIdempotent accepts the canonical ATA only.
fn create_associated_token_account(
    payer: Pubkey,
    owner: Pubkey,
    address: Pubkey,
    mint: Pubkey,
) -> Instruction {
    Instruction {
        program_id: ASSOCIATED_TOKEN,
        accounts: vec![
            AccountMeta::new(payer, true),
            AccountMeta::new(address, false),
            AccountMeta::new_readonly(owner, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new_readonly(SYSTEM_PROGRAM, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
        data: vec![1],
    }
}

async fn options(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<Withdraw>,
) -> Result<impl IntoResponse> {
    let (config, wallet, credential_id) = profile(&state, &headers).await?;
    available(config).ok_or_else(unavailable)?;
    let (plan, nonce, now) = Withdrawal::prepare(config, &wallet, request).await?;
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
    request: Withdraw,
    proof: Proof,
}

async fn submit(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<Submit>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let limit = available(config).ok_or_else(unavailable)?;
    let (plan, nonce, now) = Withdrawal::prepare(config, &wallet, input.request).await?;
    let (verify, approval) =
        input
            .proof
            .verify(config.program, &wallet, plan.action(nonce), now)?;
    let instructions = plan.instructions(config, &wallet, verify, approval).await?;
    let signature = submit_sponsored(&state, config, &wallet, nonce, instructions, limit)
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
        .route("/auth/smart-wallet/withdraw/options", post(options))
        .route("/auth/smart-wallet/withdraw", post(submit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_the_source_amount_and_destination() {
        let recipient = Pubkey::new_unique();
        let mut plan = Withdrawal {
            accounts: Accounts::derive(
                &Pubkey::new_unique(),
                &Pubkey::new_unique(),
                CollateralMint::default(),
            ),
            destination: associated_token_address(&recipient, MINT),
            recipient,
            amount: 250_000,
            source: Source::Wallet,
            create_destination: true,
            create_wallet_token: false,
        };
        let expected = plan.action(4);
        assert_eq!(expected.kind, WITHDRAW_WALLET);
        plan.source = Source::Trading;
        assert_eq!(plan.action(4).kind, WITHDRAW_EXCHANGE);
        assert_eq!(plan.action(4).payload, expected.payload);
        plan.accounts.mint = DEVNET_USDC;
        assert_ne!(plan.action(4).payload, expected.payload);
        plan.accounts.mint = MINT;
        plan.amount += 1;
        assert_ne!(plan.action(4).payload, expected.payload);
        plan.amount -= 1;
        plan.recipient = Pubkey::new_unique();
        assert_ne!(plan.action(4).payload, expected.payload);
        assert!(within_available("5", 4).is_err());
        assert!(within_available("0", 4).is_err());
        assert_eq!(within_available("4", 4).unwrap(), 4);
    }
}
