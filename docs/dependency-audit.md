# Dependency audit

Run before each release. Last checked 2026-12-03 (issue #129).

```sh
cargo audit                          # program workspace (root)
(cd services/indexer && cargo audit) # indexer
(cd app && npm audit)                # app
```

Don't run `npm audit fix --force`: it proposes downgrades such as
`@anchor-lang/core` 0.0.0.

## Accepted findings

Each is either not in the shipped code or has no fixed version. Re-check them
on every Solana, Anchor or Turbo upgrade.

| Where | Package | Why it stays |
| --- | --- | --- |
| Program | `crypto-bigint` 0.5.5 (RUSTSEC-2026-0387) | Via `k256`, which `solana-secp256k1-recover` only uses off-chain. The SBF program doesn't contain it. Listed in `.cargo/audit.toml`. |
| Program, indexer | `curve25519-dalek` 4.1.3 (RUSTSEC-2026-0620) | Bug in the AVX-512 backend, which needs nightly. Both build on stable 1.97.1. 5.x needs `ed25519-dalek` 3, which Solana 4 doesn't use yet. |
| Indexer | `libsqlite3-sys` (RUSTSEC-2026-0459) | In `Cargo.lock` only; `cargo tree -i libsqlite3-sys -e normal` is empty. |
| App | `elliptic`, `@ethersproject/*`, `@dha-team/arbundles` | Through `@ardrive/turbo-sdk` 2.2.0 (latest). The flaws need signing with a secp256k1 private key; rules uploads are signed by the user's Solana wallet (ed25519), so no such key exists. No fixed `elliptic` release. |
| App | `bigint-buffer` via `@solana/spl-token` | No fixed release. Inputs are fixed-size token account fields. |
| App | `toml` via `@anchor-lang/core` | Node build only (reads `Anchor.toml`); the browser build doesn't include it. |

## Fixed in #129

- Indexer: `rustls-webpki` 0.103.17, `webpki-roots` 1.0.12, `url` 2.5.9,
  `zstd` 0.13.6, `zstd-safe` 7.4.2, `zstd-sys` 2.2.0, `pin-project-lite` 0.2.19.
- Program workspace: `ctutils` 0.4.8, `pin-project-lite` 0.2.19.
- App: removed the unused `x402-fetch` (and its wallet stack). Turbo's lazy
  import of it now resolves to `app/lib/x402-fetch-disabled.ts`, which fails
  on load, so a paid upload can't happen. `ws`, `secp256k1` and `cross-spawn`
  are pinned to patched versions with `overrides`.
- npm audit: 73 findings (4 critical, 40 high) → 34 (4 critical, 5 high),
  all in the table above.
