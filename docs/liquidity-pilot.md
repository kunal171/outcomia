# Liquidity pilot decisions

**Proposed for review.** One public, pre-match GameDay binary market on Solana
Devnet with an approved test mint. Keep maker rewards, creation eligibility and
creator fee claims separate. The first epoch is a dry run. The fee pilot applies
to one newly created market after the review. Existing public books can supply
the scoring baseline.

## 1. Reviewed creation

The applicant signs the reviewed terms. A designated admin issues a scoped
`MarketCreatorGrant` and an active protocol admin creates the market on the
applicant's behalf. Reuse the existing initializer's validation and resolution
rules. It requires the creating admin to be the primary resolver, so the
initializing admin and the fallback resolver must both be independent of the
applicant. The applicant receives the fee entitlement. The grant confers no
admin or resolver authority.

- Bind acceptance to the beneficiary, cluster and program, approved terms
  digest, expiry and single-use approval. Validate the grant and consume its
  creation allowance in the same transaction that establishes the market and
  entitlement. Check transaction size with the actual signatures and terms.
- An expired or revoked grant blocks further creation. Accrued claims,
  cancellation, withdrawal and redemption stay available. The existing
  [club grant](clubs.md#who-can-open-a-club) keeps its own rules.
- For the first claim, use a directly signing wallet. The passkey wallet
  validates exact CPI instruction shapes, so verify normal trading with the
  selected matching path before enabling it for mobile. A passkey beneficiary
  needs its own fresh-approval claim flow and test coverage. [Wallet CPI allowlist](../programs/outcomia-wallet/src/exchange.rs)

## 2. Canonical market identity

Check two things during review. The event key identifies the fixture and
question, using a provider namespace, stable fixture ID, question type and
observation window. The versioned terms digest distinguishes the exact
contract offered. It covers ordered outcome definitions, settlement source
and rules version, close and review timing, collateral mint, payout, tick,
lot and access scope. Use a fixed, typed encoding with amounts in atoms and
timestamps in UTC seconds. Store the published rules hash separately for
evidence. Editing a title or moving identical rules to a new URI leaves the
identity unchanged.

Review existing books under the same event key before approving a draft.
Equivalent public listings link to the same market address and fee
beneficiary. Different terms and restricted clubs remain separate. The
approved canonical identity must be reserved atomically for the pilot market,
so two concurrent approvals cannot create two pilot books for it. Keep the
binding after close. Existing market addresses remain valid.

## 3. Fee allocation and claims

Use a separate per-market entitlement for the approved mint and immutable
beneficiary. Create it before trading opens. Track cumulative qualifying fees,
allocated creator atoms and paid creator atoms with checked integer arithmetic.
Keep the approved activation and policy version on the entitlement.

```text
creator allocation = floor(cumulative qualifying fee atoms / 2)
creator credit     = new allocation − previous allocation
protocol credit    = charged fee atoms − creator credit
claimable          = creator allocation − creator atoms paid
```

Two successive one-atom fees credit one atom to the protocol on the first fill
and one to the creator on the second. Pauses and claims preserve the cumulative
total. Credit the split in the same transaction as the fill. The enabled direct
and complementary paths must apply the same entitlement, including for packed
fills. Every alternate or legacy settlement path for the pilot book must
either apply the split or reject it. A caller-supplied optional account alone
cannot decide eligibility.

Only a beneficiary-authorized claim pays into a beneficiary-owned token
account for that mint. The protocol book balance contains only its share, so
sweeping it cannot spend the creator allocation. Preserve the claim and its
vault backing through market shutdown. Reconcile the shared vault against
available and locked user cash, unswept protocol fees, outstanding creator
claims and other existing liabilities. Reconcile outcome backing separately.
Proposed Invalid policy retains fees on completed trades and preserves
ordinary contract redemption. Confirm that policy before activation.

## 4. Maker epoch

Start from a complete finalized opening snapshot of the eligible book. Replay
placements, updates, fills and cancellations in ledger order, then compare
the result with an independent end-of-window snapshot. For the dry run, count
time with both an eligible direct YES bid and ask from the same authoritative
wallet, subject to a minimum size, maximum spread and freshness limit. Cap
credit per wallet and market per epoch. Report complementary depth separately
until its scoring rules are approved. A wallet is neither a person nor proof
of independence.

Keep the scoring version, mint, eligible markets, interval, slot range, input
coverage and review outcome in the epoch record. Missing timestamps, replay
gaps or stale snapshots make the affected scoring window unavailable. Review
self-trading and suspected related wallets privately before approving a score.
A score is evidence for a grant application. Reward approval and any later
distribution require a separate capped test-token budget and reconciled receipts.

## Decisions before activation

1. Confirm the single-mint binary scope, grant issuer, expiry and allowance.
2. Choose the fixture feed and permitted evidence, resolver roles and Invalid
   fee treatment. Confirm where the protocol half is held.
3. Confirm the eligible baseline market, epoch length, scoring thresholds,
   review policy and maximum reward budget after measuring the dry run.

Before exposing claims, verify the deployed program and IDL, reproduce the fee
split across direct and complementary fills, and replay accrual, sweep and
claim events against finalized account balances. Include revoked grants,
duplicate requests, repeated claims and closing a market with a pending claim.
See [deployment](deployment.md) for the existing upgrade and IDL process.
