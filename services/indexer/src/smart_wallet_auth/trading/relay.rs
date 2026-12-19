//! Validates the CPI batch before issuing a short-lived quote. A quote signs
//! a separate payload and cannot pay fees until the session signs the message.
use super::*;
use ed25519_dalek::{Signature as EdSignature, VerifyingKey};
use solana_message::VersionedMessage;
use solana_signature::Signature;

const MAX_PACKET: usize = 1_232;
const MAX_NETWORK_FEE: u64 = 50_000;
const ORDER_BYTES: usize = 246;
const LEVEL_BYTES: usize = 215;
const QUOTE_SECONDS: i64 = 30;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    #[serde(deserialize_with = "from_text")]
    address: Pubkey,
    writable: bool,
}

#[derive(Deserialize)]
struct ExchangeInstruction {
    data: String,
    accounts: Vec<Account>,
}

#[derive(Deserialize)]
struct QuoteRequest {
    #[serde(deserialize_with = "from_text")]
    market: Pubkey,
    #[serde(deserialize_with = "from_text")]
    session: Pubkey,
    instructions: Vec<ExchangeInstruction>,
}

fn from_text<'de, D, T>(input: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    String::deserialize(input)?
        .parse()
        .map_err(serde::de::Error::custom)
}

fn invalid() -> AuthError {
    AuthError(StatusCode::BAD_REQUEST, "Invalid mobile order transaction")
}

fn session_active(settings: &WalletConfig, session: Pubkey, now: i64) -> Result<()> {
    require_classical(settings)?;
    if session == Pubkey::default()
        || settings.session != session
        || settings.session_expires_at <= now
    {
        return Err(conflict("Start a trading session on this device"));
    }
    Ok(())
}

/// The transfer is server-built. Client inputs can only select reviewed
/// operations against this public book, with the wallet PDA as the CPI owner.
fn wrap(
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    market: Pubkey,
    book: BinaryBook,
    session: Pubkey,
    payer: Pubkey,
    inputs: Vec<ExchangeInstruction>,
) -> Result<(Vec<Instruction>, Vec<(Pubkey, usize)>)> {
    let mint = book.mint.key();
    let book = book.address;
    if inputs.is_empty() || inputs.len() > 4 {
        return Err(invalid());
    }
    let position = position(config, &market, &wallet.authority);
    let quote = Pubkey::find_program_address(
        &[b"asset_balance", wallet.authority.as_ref(), mint.as_ref()],
        &config.exchange,
    )
    .0;
    let mut rent = Vec::new();
    let mut instructions = Vec::new();
    let standalone = inputs.len() == 1;
    for input in inputs {
        let inner = URL_SAFE_NO_PAD.decode(input.data).map_err(|_| invalid())?;
        let accounts = input.accounts;
        let at = |index: usize| accounts.get(index).map(|key| key.address);
        let kind = inner.get(..8).ok_or_else(invalid)?;
        let init = kind == discriminator("global:initialize_prediction_position");
        let cancel = kind == discriminator("global:cancel_shared_order");
        let place = kind == discriminator("global:place_shared_order");
        let direct = kind == discriminator("global:match_shared_order");
        let complement = kind == discriminator("global:match_shared_complement");
        let valid = if init {
            inline_trading_enabled()
                && standalone
                && inner.len() == 8
                && accounts.len() == 3
                && at(0) == Some(market)
                && at(1) == Some(position)
                && at(2) == Some(SYSTEM_PROGRAM)
                && accounts[1].writable
        } else {
            match (cancel, place, direct, complement) {
                (true, false, false, false) => {
                    inner.len() == 8
                        && accounts.len() == 11
                        && at(0) == Some(book)
                        && at(2) == Some(quote)
                        && at(3) == Some(position)
                }
                (false, true, false, false) => {
                    inner.len() == 34
                        && accounts.len() == 11
                        && at(3) == Some(quote)
                        && at(4) == Some(position)
                        && at(10) == Some(SYSTEM_PROGRAM)
                        && rent.is_empty()
                }
                (false, false, true, false) => {
                    inner.len() == 28
                        && accounts.len() == 14
                        && at(9) == Some(quote)
                        && at(10) == Some(position)
                }
                (false, false, false, true) => {
                    inner.len() == 28
                        && accounts.len() == 18
                        && at(7) == Some(quote)
                        && at(8) == Some(position)
                        && at(9) == Some(mint)
                }
                _ => false,
            }
        };
        if !valid
            || (!cancel
                && !init
                && (!matches!(inner[8], 1 | 2) || at(0) != Some(market) || at(1) != Some(book)))
            || accounts
                .iter()
                .any(|key| [payer, session, wallet.config].contains(&key.address))
        {
            return Err(invalid());
        }
        if init {
            rent.push((position, POSITION_BYTES));
        }
        if place {
            rent.extend([
                (accounts[5].address, ORDER_BYTES),
                (accounts[6].address, LEVEL_BYTES),
            ]);
        }
        let mut data = discriminator("global:execute_trade").to_vec();
        inner.serialize(&mut data).map_err(|_| unavailable())?;
        let mut keys = vec![
            AccountMeta::new(wallet.config, false),
            AccountMeta::new(wallet.authority, false),
            AccountMeta::new_readonly(config.exchange, false),
            AccountMeta::new_readonly(session, true),
        ];
        keys.extend(accounts.into_iter().map(|account| {
            if account.writable {
                AccountMeta::new(account.address, false)
            } else {
                AccountMeta::new_readonly(account.address, false)
            }
        }));
        instructions.push(Instruction {
            program_id: config.program,
            accounts: keys,
            data,
        });
    }
    Ok((instructions, rent))
}

/// The leading unsupported Solana message version and domain string keep this
/// signature distinct from a valid transaction signed by the fee payer.
fn quote_payload(wallet: &Pubkey, expires: i64, last_valid: u64, message: &[u8]) -> Vec<u8> {
    let mut payload = b"\xffoutcomia/mobile-trading-quote/v1".to_vec();
    payload.extend_from_slice(wallet.as_ref());
    payload.extend_from_slice(&expires.to_le_bytes());
    payload.extend_from_slice(&last_valid.to_le_bytes());
    payload.extend_from_slice(&Sha256::digest(message));
    payload
}

fn verifies(key: Pubkey, payload: &[u8], signature: Signature) -> bool {
    VerifyingKey::from_bytes(&key.to_bytes()).is_ok_and(|key| {
        key.verify_strict(payload, &EdSignature::from_bytes(signature.as_array()))
            .is_ok()
    })
}

async fn quote(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<QuoteRequest>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let (sponsor, _) = sponsor(config)?;
    let (settings, now, book) = tokio::try_join!(
        settings(config, &wallet),
        chain_time(&config.rpc),
        binary_book(config, &request.market)
    )?;
    session_active(&settings, request.session, now)?;
    let (mut instructions, rent) = wrap(
        config,
        &wallet,
        request.market,
        book,
        request.session,
        sponsor.key.pubkey(),
        request.instructions,
    )?;
    if let Some(transfer) = rent_transfer(config, &wallet, &rent).await? {
        instructions.insert(0, transfer);
    }
    let (blockhash, last_valid) = within(
        config
            .rpc
            .get_latest_blockhash_with_commitment(CommitmentConfig::finalized()),
    )
    .await?;
    let message =
        Message::new_with_blockhash(&instructions, Some(&sponsor.key.pubkey()), &blockhash);
    if within(config.rpc.get_fee_for_message(&message)).await? > MAX_NETWORK_FEE {
        return Err(unavailable());
    }
    let transaction = VersionedTransaction {
        signatures: vec![Signature::default(); 2],
        message: VersionedMessage::Legacy(message),
    };
    let raw = wincode::serialize(&transaction).map_err(|_| unavailable())?;
    if raw.len() > MAX_PACKET {
        return Err(AuthError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "This order batch exceeds the Solana packet limit. Try a smaller quantity.",
        ));
    }
    let expires = (now + QUOTE_SECONDS).min(settings.session_expires_at);
    let proof = sponsor.key.sign_message(&quote_payload(
        &wallet.config,
        expires,
        last_valid,
        &transaction.message.serialize(),
    ));
    Ok(response(json!({
        "transaction": URL_SAFE_NO_PAD.encode(raw), "quote": proof.to_string(), "expiresAt": expires,
        "lastValidBlockHeight": last_valid, "blockhash": blockhash.to_string(),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RelayRequest {
    transaction: String,
    #[serde(deserialize_with = "from_text")]
    quote: Signature,
    expires_at: i64,
    last_valid_block_height: u64,
}

async fn relay(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<RelayRequest>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let (sponsor, limit) = sponsor(config)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(request.transaction)
        .map_err(|_| invalid())?;
    if bytes.len() > MAX_PACKET {
        return Err(invalid());
    }
    let mut transaction: VersionedTransaction =
        wincode::deserialize(&bytes).map_err(|_| invalid())?;
    let VersionedMessage::Legacy(message) = &transaction.message else {
        return Err(invalid());
    };
    let [_, session_signature] = transaction.signatures.as_slice() else {
        return Err(invalid());
    };
    let [payer, session, ..] = message.account_keys.as_slice() else {
        return Err(invalid());
    };
    let raw = transaction.message.serialize();
    if message.header.num_required_signatures != 2
        || *payer != sponsor.key.pubkey()
        || *payer == *session
        || !verifies(
            *payer,
            &quote_payload(
                &wallet.config,
                request.expires_at,
                request.last_valid_block_height,
                &raw,
            ),
            request.quote,
        )
        || !verifies(*session, &raw, *session_signature)
    {
        return Err(invalid());
    }
    let (settings, now) = tokio::try_join!(settings(config, &wallet), chain_time(&config.rpc))?;
    session_active(&settings, *session, now)?;
    if now >= request.expires_at {
        return Err(conflict("The order quote expired. Refresh and try again."));
    }
    transaction.signatures[0] = sponsor.key.sign_message(&raw);
    let signature = broadcast(
        &state,
        config,
        &wallet,
        None,
        transaction,
        request.last_valid_block_height,
        SponsorBudget::Trading(limit),
    )
    .await?;
    Ok(response(json!({ "signature": signature })))
}

pub(super) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet/trading/order/quote", post(quote))
        .route("/auth/smart-wallet/trading/order", post(relay))
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_keypair::Keypair;
    use solana_rpc_client::nonblocking::rpc_client::RpcClient;
    use std::sync::Arc;

    #[test]
    fn fee_quote_binds_the_exact_message_wallet_and_expiry() {
        let payer = Keypair::new();
        let wallet = Pubkey::new_unique();
        let signed = quote_payload(&wallet, 30, 40, b"original");
        let signature = payer.sign_message(&signed);
        assert!(verifies(payer.pubkey(), &signed, signature));
        for altered in [
            quote_payload(&wallet, 30, 40, b"changed"),
            quote_payload(&Pubkey::new_unique(), 30, 40, b"original"),
            quote_payload(&wallet, 31, 40, b"original"),
            quote_payload(&wallet, 30, 41, b"original"),
        ] {
            assert!(!verifies(payer.pubkey(), &altered, signature));
        }
    }

    #[test]
    fn wraps_only_public_binary_instructions_with_the_wallet_and_session() {
        let config = SmartWalletAuth {
            program: Pubkey::new_unique(),
            exchange: Pubkey::new_unique(),
            rpc: Arc::new(RpcClient::new_mock("succeeds".into())),
            sponsor: None,
        };
        let wallet = ProfileWallet::derive(&config.program, b"test", [2; 33]);
        let payer = Pubkey::new_unique();
        let session = Pubkey::new_unique();
        let market = Pubkey::new_unique();
        use crate::smart_wallet_auth::collateral;
        for mint in [collateral::MINT, collateral::DEVNET_USDC] {
            let book = BinaryBook {
                address: Pubkey::new_unique(),
                mint: CollateralMint::checked(mint).unwrap(),
            };
            let position = position(&config, &market, &wallet.authority);
            let quote = Pubkey::find_program_address(
                &[b"asset_balance", wallet.authority.as_ref(), mint.as_ref()],
                &config.exchange,
            )
            .0;

            for (name, bytes, len, quote_at, position_at) in [
                ("place_shared_order", 34, 11, 3, 4),
                ("cancel_shared_order", 8, 11, 2, 3),
                ("match_shared_order", 28, 14, 9, 10),
                ("match_shared_complement", 28, 18, 7, 8),
            ] {
                let make = |account: Pubkey| {
                    let mut data = discriminator(&format!("global:{name}")).to_vec();
                    data.resize(bytes, 1); // YES outcome in placement and match instructions.
                    let mut accounts: Vec<_> = (0..len)
                        .map(|_| Account {
                            address: Pubkey::new_unique(),
                            writable: true,
                        })
                        .collect();
                    if name == "cancel_shared_order" {
                        accounts[0].address = book.address;
                    } else {
                        accounts[0].address = market;
                        accounts[1].address = book.address;
                    }
                    accounts[quote_at].address = quote;
                    accounts[position_at].address = position;
                    if name == "place_shared_order" {
                        accounts[10].address = SYSTEM_PROGRAM;
                    }
                    if name == "match_shared_complement" {
                        accounts[9].address = mint;
                    }
                    accounts[len - 2].address = account;
                    // The complement and direct tail is a queue or rent recipient hint.
                    ExchangeInstruction {
                        data: URL_SAFE_NO_PAD.encode(data),
                        accounts,
                    }
                };
                let mut wrong = make(Pubkey::new_unique());
                wrong.accounts[quote_at].address = Pubkey::new_unique();
                assert!(wrap(&config, &wallet, market, book, session, payer, vec![wrong]).is_err());
                let (result, rent) = wrap(
                    &config,
                    &wallet,
                    market,
                    book,
                    session,
                    payer,
                    vec![make(Pubkey::new_unique())],
                )
                .unwrap();
                assert_eq!(
                    result[0].accounts[0],
                    AccountMeta::new(wallet.config, false)
                );
                assert_eq!(
                    result[0].accounts[1],
                    AccountMeta::new(wallet.authority, false)
                );
                assert_eq!(
                    result[0].accounts[3],
                    AccountMeta::new_readonly(session, true)
                );
                assert_eq!(rent.len(), if name == "place_shared_order" { 2 } else { 0 });
                assert!(wrap(
                    &config,
                    &wallet,
                    market,
                    book,
                    session,
                    payer,
                    vec![make(payer)]
                )
                .is_err());
            }
        }
    }
}
