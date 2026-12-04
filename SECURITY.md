# Security policy

Outcomia runs on Solana devnet with test tokens. Please still report
anything that could let someone take funds, change markets or results, or
act as another user.

## Reporting

Use GitHub's private reporting: **Security → Report a vulnerability** on
this repository. Don't open a public issue for an unfixed problem.

Include what is affected (program instruction, app route, indexer endpoint),
steps to reproduce, and the impact. We aim to reply within 3 days.

## Scope

- The Solana program in `programs/outcomia`
  (`AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL` on devnet).
- The app at outcomia.xyz and its API routes in `app/app/api`.
- The indexer in `services/indexer`.

Out of scope: devnet SOL or test token amounts, rate limits on public
devnet RPCs, and findings that need a compromised wallet or device.

## Supported versions

Only the latest `master` and the program currently deployed on devnet.
