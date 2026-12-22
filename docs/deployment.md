# Devnet deployment

Every account here is on Solana devnet and has no value. Record only public
addresses and signatures here: never keys, seed phrases or keypair contents.

## Program and governance

| Account | Address |
| --- | --- |
| Program | [`AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL`](https://explorer.solana.com/address/AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL?cluster=devnet) |
| ProgramData | `A4zPViwdWBgB7ttkEg5dGqumXJ7ZygogEwVHgUb3VBrY` |
| Upgrade authority, super admin | `BX6RJHGbi7msj7t1ECCX6T1ZvvetHDK6UkjzAhPfWngq` |
| Protocol config `["protocol_config"]` | `433qRcpUj1dizPRRp5Cghr6h3sfje8S6HXq4kkAxScmG` |
| Super-admin record `["admin", authority]` | `9S5PMZmbnm3YvAsi3quKGChE16qJaMS1uAbUnkJ5a5xg` |

## Settings

| Setting | Value |
| --- | --- |
| Taker fee | 10 bps |
| Club rules | 100,000 / 1,000 members, 2 clubs per owner, 5 admins |
| Club collateral | tUSDC `FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd`, label `tUSDC` (set 2026-12-04) |
| Deposit rules | tUSDC `FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd`, $100 / $200, 120% SOL buffer, Pyth SOL/USD, 60 s, 1% |
| Disputes | 5 days club / 3 days other, bond 1 token, 7-day ruling deadline, treasury `BX6R…Wngq` (moving to `5J8Q…dwJFe`, which also receives all swept fees). Price markets get their own 30-minute window (`set_market_dispute_window`) |

## Test tokens

All tokens use the legacy SPL Token program
(`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`).

| Token | Mint | Decimals |
| --- | --- | --- |
| tUSDC (prediction collateral) | `FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd` | 6 |
| tBTC (faucet base) | `FggaZG7eJ5tpr2vmpNMbMCHkWkcw9n2Nhmf54g3wQwGk` | 8 |
| tUSDT (faucet quote) | `8KRa3QwidV2yZspR3wr4p3eNzq2KtejMbU1tZUgNLdtt` | 6 |

**Server faucet.**
- **Authority:** the `tBTC/tUSDT` mint authority is a dedicated server key,
  `8S2nAYrpqBoPFvXj7HSGHvuGnpNBEk1RHUbXQXmMB84B`. Its secret lives only in the
  encrypted Vercel settings (`FAUCET_AUTHORITY_SECRET_KEY`).
- **What a claim does:** it mints fixed amounts and creates missing token
  accounts.
- **Proof of ownership:** the wallet signs a claim message (wallet, tokens,
  site, time; valid for 5 minutes) with `signMessage`. No transaction is
  approved. Nobody can spend another wallet's claim (`app/lib/faucet-claim.ts`).
- **Limits:** one claim per wallet, and five per hashed IP per hour, counted in
  Upstash Redis (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`).
  - **Failed mint:** the claim is handed back.
  - **Without Redis:** the faucet turns itself off.
  - **Sybil resistance:** none. Each new wallet costs the faucet key the rent
    for its token accounts (about 0.004 SOL), which the wallet can reclaim.
- Stats and public profiles use fixed, cookie-free GET
  endpoints. Fresh stats are shared for one minute and profiles for 30 seconds.
  Upstash keeps the last successful stats for up to 24 hours and profiles for
  15 minutes so the app can show their update time during an outage. Signed-in
  profile edits still require a fresh authenticated read.
- **RPC proxy limit:** 60 requests per client per 10 s, per instance and, with
  Upstash set, across all instances (one Redis call per request;
  `RPC_PROXY_SHARED_LIMIT=false` turns the shared part off). A Redis error or a
  reply slower than 300 ms falls back to the per-instance limit.
- **Mainnet:** never use this design for valuable assets.

## Upgrading

```bash
anchor build
anchor test --skip-deploy
solana program show AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL -u devnet
# extend first if the new .so is larger than the program account
solana program extend AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL <bytes> -u devnet
solana-keygen new --no-bip39-passphrase -o <private-dir>/buffer-keypair.json
solana program deploy target/deploy/outcomia.so \
  --program-id AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL \
  --upgrade-authority ~/.config/solana/id.json \
  --buffer <private-dir>/buffer-keypair.json \
  --with-compute-unit-price 20000 --max-sign-attempts 30 -u devnet
```

**Rules.**
- **Build:** release builds come from `anchor build`, which makes SBPF v3.
  Plain `cargo build-sbf` makes SBPF v0, which devnet refuses ("sbpf_version
  required by the executable which are not enabled"). CI uses it only for
  tests.
- **Account size:** after an upgrade the program account can shrink back to the
  program's size, so check `solana program show` before every upgrade instead
  of relying on the last extension.
- **Program ID:** always pass `--program-id`. In a fresh checkout, `anchor build`
  makes a random `target/deploy/outcomia-keypair.json`, and a bare
  `anchor deploy` would deploy to a new address. Don't run `anchor keys sync`.
- **RPC:** add `--use-rpc` only with an authenticated RPC, because public devnet
  rate-limits writes. Without it, writes go straight to validators.
- **Buffer key:** keep it somewhere that survives a restart, not a temp folder.
- **Resuming:** rerun the same command with the same buffer key.
- **Verification:**
  - **Bytes:** dump the program and compare the first `len(outcomia.so)` bytes
    with the local build.
  - **Accounts:** compare the program-account hashes from before and after.
- **IDL:** upgrades skip the on-chain IDL (`--no-idl`), because Anchor's metadata
  step fails with `Cannot find module '@solana/kit'`. The app uses the locally
  built IDL (`app/scripts/sync-idl.mjs`).
- **Order:**
  1. **Indexer first:** back up its database, then merge. Northflank builds
     `master` on every merge; confirm the new version is running. It keeps older
     IDLs, so it decodes both versions.
     - **IDL history:** before merging a program change, copy the deployed
       `app/idl/outcomia.json` to `app/idl/history/outcomia-<date>.json` and add
       it to `IDL_HISTORY` in `account_codec.rs`.
     - **One build:** merge a stack as one change, or pause Northflank's
       auto-deploy. A build from the middle of a stack moves the database's IDL
       hash to its own IDL, and the final build then stops with "identity
       mismatch". The fix is to set `indexer_identity.idl_hash` back to the
       deployed IDL's SHA-256 and restart.
  2. **Program:** upgrade it.
  3. **Settings:** set any new ones in Admin → Platform config.
  4. **App:** Vercel deploys `master` on merge, so the app can go live before
     the program. Keep the gap short.

## Release history

| Date | Release | Size | Notes |
| --- | --- | --- | --- |
| 2026-12-06 | GameDay live: live operators, live markets, pause/resume, cancel and settle (#231) | 3,454,760 B (account extended by 150,000) | Slot 530150688; sha `80ad4046…`; byte-identical; all 1,238 accounts unchanged; indexer e8de7d1 first (no DB backup: no migrations); bot `DQ8n…xji3` added as live operator; 8 live markets on Tottenham v Arsenal (ESPN 401879209) |
| 2026-12-05 | Club multi-outcome markets (#200, #203, #204, #206, #207) and the fee sweep to the treasury (#201) | 3,351,016 B (account extended by 400,000) | Slot 529707704; sha `848c9d37…`; byte-identical; all 1,165 accounts unchanged; indexer 8e40df0 first; settlement runner restarted on 8e40df0; club smoke (`devnet-club-multi-smoke.mjs run`) passed, `finish` due after the 5-day club window (10 Dec) |
| 2026-12-04 | Per-market dispute window (#194) | 2,994,656 B (account extended by 50,000) | Slot 529436663; sha `98d19ff6…`; byte-identical; all 2,052 accounts unchanged; 30-minute window set on the 7 devnet price markets; settlement runner started |
| 2026-12-03 | Security batch (#184–#189): fee quote, closing finished orders, admin-only term buffers, club collateral list, fixed deposit token, two-step super-admin handover | 2,978,296 B (account extended by 250,000) | Slot 529113387; sha `f23c30e1…`; byte-identical; all 1,927 accounts unchanged. First attempt refused: the buffer was an SBPF v0 build. On 2026-12-04 tUSDC was listed and 823 finished orders were closed |
| 2026-12-02 | Direct challenges | 2,907,800 B (account 2,913,192 B, extended by 70,000) | Slot 528574765; byte-identical; existing instructions unchanged; app and indexer need no settings |
| 2026-11-29 | Club creator grants (#114) | 2,760,168 B (account 2,843,192 B, extended by 100,000) | Slot 527547461; byte-identical; all 1,651 accounts unchanged; program upgraded before the indexer; no wallets granted |
| 2026-11-28 | Club deposits, lifecycle, disputes (M2a, M2b, M3) | 2,743,192 B (extended by 340,000) | Slot 527209470; byte-identical; settings above applied; counts recorded for the 6 existing clubs |
| 2026-11-23 to 25 | Public clubs (CC1), then club rules (M1) | 2,403,192 B after M1 | Club rules set; existing clubs upgraded |
| 2026-11-22 | Clubs and private markets | 2,229,320 B | Slot 525062763; all 70 accounts unchanged |
| 2026-11-21 | Complementary matching | 1,816,760 B | `match_shared_complement`, `match_multi_outcome_complement` |
| 2026-11-21 | Release hardening and multi-outcome | 1,727,496 B | Two-wallet multi-outcome smoke test passed |
| 2026-11-06 | Shared wallet, resolution, redemption | 1,399,440 B | All 17 accounts unchanged |

Evidence from smoke runs is in [`devnet/evidence/`](../devnet/evidence/).

**Older deployments.** These are history only; the current IDL doesn't support them.
- **Program `BPdNF5Cn…PgWL`:** the previous full-feature deployment.
- **Program `Honq7kkN…393cR`:** an even earlier market layout.
- **Market `9t1vydxL…9kqa`** (`tBTC/tUSDT`): uses the layout from before
  `open_order_count`.
