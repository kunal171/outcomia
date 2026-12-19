# Profiles and P&L

A trader has one public profile (username, name, bio, links) shared by the
Solana and Canton sides of the app. The profile shows P&L per chain and, once
both chains have history, a combined USD total.

| Milestone | Status |
| --- | --- |
| 1. Accounts, Canton sign-in and linking | Built (outcomia-canton #36, outcomia #106) |
| 2. Canton parties shown as profiles | Built |
| 3. Canton P&L | Blocked (see below) |
| 4. Combined USD P&L | Built for Solana (#107) |

## Accounts

- **Storage:** profiles live in the Solana indexer and are owned by a `user_id`.
- **Linked accounts:** a user has linked Solana wallets and Canton parties. Each
  account belongs to one user.
- **Sign-in:** a trader can sign in with either chain and link the other later.
- **No merging:** if a party already has its own user, linking is refused, so two
  profiles are never merged silently.

**Solana sign-in:** a signed challenge sets the `outcomia_session` cookie.

**Canton sign-in and linking use a ledger claim instead of `signMessage`.**
- **Why not `signMessage`:** CIP-0103 doesn't fix the signature format or how to
  check it against a party, so a server can't verify it safely.
- **Steps:**
  1. The indexer issues a short-lived nonce (`/auth/canton/challenge`).
  2. The wallet creates a `ProfileClaim` (outcomia-canton `Outcomia.Profiles`)
     through `prepareExecute`.
     - **Parties:** the signatory is the party and the observer is the operator.
     - **Fields:** `purpose` (`SignIn` or `Link`), `nonce` and an optional
       `solanaWallet`.
  3. The indexer reads the claim with a read-only operator token and checks the
     party, wallet, nonce and age (at most 10 minutes) (`/auth/canton/verify`).
     - **Lookup:** it fetches only that claim by contract ID
       (`/v2/events/events-by-contract-id`) and reads at most 64 KiB, so old
       claims can't slow it down.
     - **Old claims:** archiving them needs write rights, so the operator
       clears them as an ops task.
  4. It starts a session, or links the party to the signed-in user.
- **Unlinking:** a signed-in Solana action (`/auth/canton/unlink`), with no
  ledger transaction. It also ends every session that party signed in
  (sessions record their party), in the same transaction.
- **Sign out everywhere:** `/auth/logout-all` ends all of the user's sessions;
  the Linked accounts card has a button for it.
- **Indexer settings:** `CANTON_JSON_API_URL`, `CANTON_READ_TOKEN` and
  `CANTON_PROFILES_PACKAGE_ID`. Without them, Canton sign-in is off.

## Display

- **`/u/<id>`:** resolves a username, a Solana wallet or a linked party.
- **Party names:** Canton pages, club rosters and the header show a party's profile
  name and avatar (`partyProfiles(parties:)`, cached in `lib/party-profiles.ts`).

## P&L

- **Solana:** comes from the indexer's `traderStats`, per collateral mint.
  - **Realized:** from fills, redemptions and fees.
  - **Unrealized:** at the last trade price.
- **USD conversion:** `lib/prices` maps each asset to a price, served by
  `/api/prices`.
  - Live valuations use CoinGecko first. Pyth fills missing or stale quotes
    through authenticated Hermes or verified mainnet feed accounts.
  - Registered test stablecoins use a fixed $1 valuation. Assets without a
    configured price are listed separately and left out of the USD total.
- **Combining:** `combinePnl` adds the per-asset rows in exact USD.

**Why Canton P&L (milestone 3) is blocked.** The Canton indexer has fills and lots
but not:
1. **Missing receipts:** receipts for cash that skips a fill (redemptions,
   splits, merges) need new Daml templates.
2. **Complement fills:** indexed complement fills.
3. **Full-set legs:** per-party full-set legs. `MultiFullSetFill` stores owners in
   lists, which the engine can't project.
4. **Model cap:** CantonGrid allows 16 models, and all 16 are used.
5. **Deployment:** remote/TestNet sources in CantonGrid and an operator read token.

Order of work: Daml receipts, then CantonGrid's model cap, the indexer models, an
app route producing `PnlRow`s, and finally deployment.

**Not verified:** a real Canton wallet creating a claim end to end. It needs a
deployed DAR with `Outcomia.Profiles`, with the app's `CANTON_PACKAGE_ID` and the
indexer's settings pointing at it.

## Passkey sign-in

Passkeys let mobile browsers open an Outcomia profile with the device screen
lock. Desktop browsers can offer a native QR prompt for a nearby phone. The
indexer verifies WebAuthn for the exact `APP_ORIGIN`. Use the same host for
enrollment and sign-in.

Enable `APP_PASSKEYS_ENABLED=true` on the indexer and
`NEXT_PUBLIC_PASSKEYS_ENABLED=true` in an app build with indexed authentication
enabled. Both default to off. For local testing use one consistent loopback
origin, such as `http://localhost:3193`, and an isolated indexer database.
With Chromium and Playwright installed, run `npm run test:passkey:browser` from
`app/` against that setup. The test covers signup, reload, passkey sign-in and
linking in both directions with a virtual authenticator and a generated test
wallet.

From **Wallet access**, a wallet user signs a fresh wallet message before
adding a passkey. A passkey user connects an extension, signs a wallet-link
message and confirms the link with their passkey. A browser wallet and its
on-chain positions continue to use the same Solana address. Linking also
supports an existing wallet profile if the profiles can merge without a
conflict.

With the mobile workspace enabled, **My profile** opens the linked Solana
profile or the editor at `/profile` for a passkey-only account. The editor
uses the indexer's `myProfile` query to look up the current user without a
wallet or party. Deploy the updated indexer before the app. No database
migration is required.

For a local UI check, enable the indexer, passkeys and smart wallets in the
app and run `node scripts/passkey-navigation-browser.test.mjs` from `app/`
with Playwright installed. It uses fixture responses on `127.0.0.1:3193`
by default and accepts `PASSKEY_TEST_ORIGIN` for another loopback origin.

### Mobile smart wallet

Passkey sign-in and profile linking are separate from transaction signing.
The mobile wallet is a separate Solana address owned by a wallet program.
Linking it to a profile leaves a connected extension wallet and its balances
at their existing address. See [Smart wallet](smart-wallet.md) for the
on-chain authorization model.
