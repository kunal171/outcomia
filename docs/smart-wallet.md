# Solana smart wallet

The Outcomia wallet program gives a phone passkey control over a Solana
program-derived address (PDA). The connected browser wallet stays associated
with the same Outcomia profile and keeps its own Solana balance and positions.
The wallet program uses the existing Outcomia exchange instructions for custody
and public binary order books.

## Approvals

- **Enrollment.** A P-256 passkey assertion creates a wallet configuration PDA
  derived from the compressed public key and an enrollment salt. A separate,
  system-owned PDA holds funds and pays exchange account rent.
- **Trading.** A passkey approves a temporary key for up to 10 minutes. The
  key can place, match and cancel allowed public binary orders. The on-chain
  program rejects other instructions from the session key.
- **Custody.** Balance initialization, deposits and binary redemption use
  passkey-approved instructions. Each withdrawal approves the mint, exact
  recipient token account and its owner, amount, and whether the funds are in
  the exchange or still in the wallet's token account.
- **Replay protection.** Each approval signs the program ID, wallet address,
  action, payload digest, current wallet nonce and an expiry of up to two
  minutes. Use a distinct program ID for each cluster. The program expects the
  exact `https://outcomia.xyz` origin and `outcomia.xyz` relying party.
- **Fees.** A Solana signer submits and pays for transactions. The PDA needs
  SOL for exchange account rent. The optional enrollment sponsor pays for
  wallet configuration and network fees. A deployment's upgrade authorities
  also control the code that can move wallet and exchange funds.

## Devnet deployment

The wallet companion first deployed at slot 532180008. The deployed SBPF v3
binary matched SHA-256
`421c0e631f22ad3a851426f4621a83f8bec161245443b4886483d9f6a1a72253`.
[Devnet program](https://explorer.solana.com/address/3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG?cluster=devnet)
· [Deployment transaction](https://explorer.solana.com/tx/52AX5soctRxZ1uU84ZbGG9tCWuQchpZfGB3Nv229JEYo8gfppKM9UHAZmqyaHrg1XaxxGkXJcm6nx9yuXNUb8nLG?cluster=devnet)

Build the devnet release with
`cargo build-sbf --arch v3 --manifest-path programs/outcomia-wallet/Cargo.toml -- --locked`.
Use a deployment buffer sized for that build.

## Wallet access

Enable passkeys and set `APP_SMART_WALLET_PROGRAM_ID` on the indexer to the
companion program on its Solana cluster. Set `NEXT_PUBLIC_SMART_WALLETS_ENABLED=true`
in the web build to show the panel. The indexer derives one wallet per profile
credential and checks the finalized configuration account before displaying its
funding address. A passkey synced to another device resolves to the same address.
New passkeys prefer P-256 when the panel is enabled. An existing passkey using
another algorithm remains usable for profile sign-in.

## Sponsored enrollment

With sponsorship configured, **Create mobile wallet** in Wallet access opens a
passkey prompt. The indexer derives the wallet from the signed-in profile and
verifies the signed enrollment challenge against Solana's clock. It builds the
transaction itself and funds a one-use rent payer. Wallet access shows the address once enrollment
finalizes.

Set `APP_SMART_WALLET_SPONSOR_KEYPAIR` to the mounted file for a dedicated
devnet payer and set `APP_SMART_WALLET_SPONSOR_DAILY_LIMIT` to the maximum
number of attempts in a rolling 24-hour window. Leave the keypair path unset
for read-only status. Enrollment requires `APP_ORIGIN=https://outcomia.xyz`
because the deployed wallet checks that WebAuthn origin. Use a separate key
with only the SOL allocated to enrollment. Failed submissions count toward the
cap. A definite preflight rejection allows a fresh approval. After an ambiguous
submission, Wallet access checks for finality or blockhash expiry before retrying.

## Receive test USDC

Choose **Collateral token** in Wallet access. A public binary market’s
**Manage mobile wallet funds** link preselects its quote mint.

| Solana Devnet token | Mint |
| --- | --- |
| outcomia-tUSDC | `FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd` |
| Devnet USDC | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Each token has its own receive address and trading balance. Deposits,
orders and claims use the same mint as the market. There is no conversion
between the two tokens. Trading sessions and wallet nonces remain shared.

Roll out the indexer before the app. Older clients that omit the mint
continue to use outcomia-tUSDC for balance reads and fund movements.
The new app requires the indexer to echo the requested balance mint.

After enrollment, Wallet access reads the selected mint and the
PDA's associated token account together. The receive address is available to
copy once the token account exists and matches the wallet and mint. A connected
browser wallet can send test USDC with one transaction that creates the account
if needed. That sender pays the account rent and network fee.

Incoming tokens appear in the mobile wallet balance.

## Trading balance

In Wallet access, **Set up trading balance** uses a passkey approval to
initialize the shared exchange balance. Once it finalizes, **Move to trading
balance** asks for approval of the exact token amount to deposit. The
indexer builds both requests from the verified mobile wallet and checks the
Solana wallet nonce before submitting the transaction.

Set `APP_SMART_WALLET_COLLATERAL_DAILY_LIMIT` on the indexer to enable these
sponsored transactions. This rolling 24-hour cap covers setup, deposits,
claims and withdrawals separately from enrollment. The sponsor pays the network fee and
rent for new accounts. Leave the setting empty for read-only balance display.
Falcon-enabled wallets require a separate signing flow.

## Withdraw test USDC

In **Wallet access**, select a token and open **Withdraw**. Choose the mobile wallet
balance or available trading collateral, enter a Solana recipient wallet
address, and review the amount and address before approving with your
passkey. Each withdrawal requires fresh approval. Locked collateral stays
with its orders.

The sponsor can create the recipient's token account in the same
transaction. Wallet access links to the transaction and refreshes both
balances after it finalizes.

## Binary trading

Open a public binary market using either supported mint and enter the order. If the mobile
wallet has no active session on this device, submitting the order asks for
one passkey approval and starts a session for up to 10 minutes. The browser
keeps the temporary key in memory. Reloading the page or signing out drops
the key. Use **End trading session** to revoke the on-chain approval early.

When approval expires, the next order requests a fresh passkey approval.
If the app cannot verify the wallet, the ticket pauses submission and retries
temporary failures after 2, 4 and 8 seconds. Use **Refresh** to check again
or **Wallet access** to review setup. A status check never submits an order.
If the website login has expired, sign in again with your passkey.

With inline funding enabled, a buy that needs more collateral shows the
exact top-up before asking for approval. The wallet moves that amount from
its matching token account and starts the session in one transaction. The
same session sets up the market position if needed and submits the order.
Setup and order submission may use separate Solana transactions. If the
order is rejected after the top-up finalizes, the funds stay available in
the trading balance. Wallet access still supports manual deposits.

Enable `APP_SMART_WALLET_INLINE_TRADING_ENABLED=true` after upgrading the
wallet companion on the target network. That setting enables the combined
funding approval and session-signed position setup. A combined funding
approval counts toward both collateral and trading sponsorship limits.
Users with both wallets can choose which wallet trades on the market.

Set `APP_SMART_WALLET_TRADING_DAILY_LIMIT` on the indexer to enable
sponsorship. It caps session changes, position setup and order submissions
in a rolling 24-hour window. The sponsor pays transaction fees and the rent
needed for supported accounts. The browser checks the quoted order before
signing it, and the indexer binds sponsorship to that exact transaction.

## Claim a resolved binary payout

In **Your position** on a finalized public binary market using either supported mint, the
mobile wallet shows the payout available from free contracts. Select
**Claim** and approve the exact YES and NO counts with your passkey.
The payout goes to the trading balance and can be withdrawn from
**Wallet access**. Cancel open orders to free any locked contracts first.

Claims use collateral sponsorship and
`NEXT_PUBLIC_PREDICTION_RESOLUTION_ENABLED=true`.

## Falcon-512 mode

The local program supports opt-in hybrid approvals using
[Blueshift's Falcon verifier](https://github.com/blueshift-gg/solana-falcon512).
To opt in, register the Falcon public key on-chain, select it with the passkey,
stage a Falcon proof of possession, then confirm with a passkey approval for the
same challenge. This revokes the active trade session.

With hybrid mode enabled, stage a Falcon proof before finalizing a sensitive
action with the passkey. Both proofs cover the same wallet nonce, action,
parameters and expiry. A successful action consumes the approval. The wallet
has no downgrade or recovery path. The caller must retain both keys.

The two proofs use separate transactions to fit the legacy Solana packet.
Falcon verification adds compute to each staged action. P-256 passkeys,
Ed25519 trading sessions and current fee payers still use classical
cryptography. A compromised session can cause trading losses during its
lifetime. Review the protocol and verifier before funding these wallets.

## Local verification

```bash
cargo build-sbf --manifest-path programs/outcomia/Cargo.toml
cargo build-sbf --manifest-path programs/outcomia-wallet/Cargo.toml
cargo test --locked -p outcomia-wallet
npm --prefix app run test:smart-wallet
```

The LiteSVM tests use the compiled programs, synthetic P-256 and Falcon keys,
and SPL Token CPIs. They check the legacy packet size for each transaction.
The browser client under `app/lib/smart-wallet/` uses
[SolQKit's TypeScript SDK](https://github.com/kunal171/solqkit/releases/tag/sdk-v0.1.0)
for spending proofs and wallet instruction builders. Outcomia supplies its
generated Anchor IDL and uses the indexer for sponsored enrollment, trading
and withdrawals. Falcon key storage and wallet recovery in Outcomia remain pending.
