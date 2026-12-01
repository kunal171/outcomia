# Devnet records

Public documents that devnet markets refer to on-chain.

- `rules/`: market rules. Each market stores the link and SHA-256 of its file.
- `evidence/`: resolution evidence, referenced the same way by outcome proposals.

Don't edit a file that a market already uses: its contents would no longer match
the on-chain hash. Links are pinned to a commit, so they survive moves, but not
rewritten history or a private repository. Earlier links point to `docs/devnet/`.

Script results and resume state live in `target/devnet/`, which git ignores.
