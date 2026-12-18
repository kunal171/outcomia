# Outcomia milestones

Use this roadmap for delivery order and release checks. Scope and status below
reflect the 18 December 2026 Devnet plan. Deliver each milestone in small PRs.
Record the merged commit and release evidence before marking work complete.

## Current baseline

| Area | Status |
| --- | --- |
| Website | The sports-first landing page is live. It leads with GameDay Live, labels Esports as a preview, and introduces the proposed liquidity programme. The in-app sidebar still uses the previous order. [Landing release](https://github.com/kunal171/outcomia/pull/275) |
| Exchange | Solana Devnet has the shared-wallet CLOB, spot, binary and 2–8 outcome prediction markets, complete-set matching and club markets. [Architecture](architecture.md) · [Deployments](deployment.md) |
| GameDay | Fixture pages, past matches, next-goal markets and basic pause, cancellation and resolution are built. Team Picks funded-entry and archive code is merged. Automated and funded rollout remains gated. [GameDay guide](gameday-live.md) |
| Esports | The public page is a preview with example data. Real fixtures and trading are planned separately. |
| Indexer and prices | GraphQL serves indexed account state, candles and finalized history. Supported app reads fall back to RPC. Portfolio USD prices use CoinGecko with Pyth fallback. Price-market settlement follows the source fixed in the market rules. [Indexer](../services/indexer/README.md) · [P&L](profiles.md#pl) · [Price markets](price-markets.md) |
| Wallet | The Solana passkey wallet supports scoped public-binary trading with short sessions and fresh approval for withdrawals. Hybrid Falcon mode is opt-in and recovery is future work. [Smart wallet](smart-wallet.md) |
| Canton | The Canton app, contracts and indexer continue on their own track and use separate network and party authorization. They are outside the Solana pilot. |

## P0 · Navigation, policy and fixture safety

### M01 · Sports-first entry points

**Status** — Landing shipped. In-app navigation planned.

- Reorder desktop and mobile in-app navigation around GameDay Live, Esports,
  Predictions and Clubs. Keep crypto, spot, portfolio and orders discoverable.
- Preserve wallet extension and passkey entry, existing deep links and the
  Canton feature flag. Show previews to signed-out visitors and require the
  appropriate wallet authority for transactions.

**Done when** — The new order works on mobile and desktop. Existing market and
profile links open normally, access gates still hold, and localized labels
reflect which products are available.

### M02 · Decide the liquidity pilot policy

**Status** — [Draft written](liquidity-pilot.md), awaiting policy review.

- Start with one new public pre-match binary market, one approved test mint and
  an admin-reviewed grant. The applicant is the fee beneficiary. An admin
  outside the beneficiary's control creates the market and acts as primary
  resolver, with an independent fallback resolver named up front.
- Agree on canonical fixture and terms identity, grant authority and limits,
  the creator's cumulative 50% share of collected fees, treatment of Invalid
  results and where the protocol share is held. Keep the reward budget separate.
- Choose the baseline book, scoring inputs and review process for the dry epoch.

**Done when** — The reviewed decision record pins pilot scope, roles, custody
invariants and the decisions needed for grants and fee accounting. Reward
thresholds and payout budgets can be set after the dry epoch.

### M03 · Harden GameDay fixture handling

**Status** — Planned. Depends on the existing live-market engine.

- Display source freshness, close time, paused state, review status and result
  evidence. Keep pre-match and in-play trading distinct.
- Replay normal fixtures, delays, stale and conflicting data, corrections
  and abandoned matches. Make operator restarts reconcile from recorded
  state. Ensure cancellations and redemptions remain available during pauses.
- Define and enforce the pre-match cutoff in the programme flow. Design and
  test on-chain delay and expiry before including next-goal books in a pilot.

**Done when** — Replayed fixtures give the same result across restart, the
market locks before the covered action, and corrections and refunds follow the
published terms. Select a pre-match fixture only after those checks pass.

## P1 · Devnet programme pilot

### M04 · Grants, canonical markets and on-chain fees

**Depends on** — Approved M02 policy and a verified Devnet program ID, IDL and
configuration. Use LocalNet while M03 fixture checks run.

- Add reviewed binary creation and one-time on-chain grant consumption.
  Reserve the canonical identity before listing. Route equivalent listings to
  one address and one beneficiary. Leave existing market IDs intact.
- Accrue a separate creator fee liability atomically on every enabled fill.
  Claims pay the beneficiary in the same mint. Treasury sweeps spend the
  protocol portion. Preserve claim access after grant revocation and closure.
- Keep current layouts readable and verify compatibility with direct fills,
  complementary fills, packed fills and the passkey trading ABI.

**Done when** — One isolated Devnet test market proves distinct beneficiary
and resolver roles, deterministic rounding for odd fees, and full conservation
through claim, sweep, revocation, cancellation and redemption. Duplicates,
unauthorized actions and aborted transactions leave balances correct.

### M05 · Indexer, creation entry point and creator dashboard

**Depends on** — M04 account and event contracts. Keep new UI behind flags
through shadow replay.

- Index finalized grants, market identity, allocations and claims with exact
  atoms, mint, event identity and checkpoints. Retain older IDL decoding.
- Wire typed GraphQL queries and `/create` to the existing public and club
  creation flows. Show grant and review status, canonical match, rules and
  resolution source. Leave administration and signing with existing roles.
- Verify existing trading reads switch to RPC and back as the indexer goes
  offline and recovers. Keep programme reports tied to verified finalized data.
- Add `/creator/dashboard` as **Your predictions**. Show earned, paid and
  claimable fees by market and mint, plus lifecycle and claim history. Include
  empty, delayed and unavailable states.

**Done when** — Indexed totals match finalized on-chain accounts after a replay
and restart. An illustrative 100-token fee total reconciles to 50 creator and
50 protocol tokens. An unauthorized caller cannot read private records or
submit grant or claim actions on someone else's behalf.

### M06 · Maker observation, rewards and pilot report

**Depends on** — M02 for a dry baseline, M03 for the eligible fixture, M04–M05
and approval for any test-token payout. Start measuring early.

- Collect a finalized opening book snapshot, then replay orders and fills
  against independent snapshots. Score quote uptime, depth and spread under a
  pinned policy. Report gaps as unavailable and review self-trading and
  related-wallet risk before grant or reward approval.
- Run a dry epoch, then review a capped test-token budget per mint if a funded
  test epoch is approved. Record distributions separately from creator fees.
- Add `/liquidity` for eligibility and programme status and
  `/liquidity/dashboard` for an authenticated maker's scores, grant, evidence
  period and reward status. Compare the pilot with its baseline.

**Done when** — Two makers complete a reproducible test period, a reviewed
grant leads to a new admin-created market, the beneficiary claims their share,
and an independent resolver settles the market. The report reconciles rewards
and creator fees separately and includes quote quality, participation and cost.

### Devnet release checks

1. Pass Rust, app, indexer and audit CI. Verify older serialized accounts,
   migrations, WebAuthn paths and byte-level fee/mint display.
2. Record the Devnet program address, deployment slot, IDL digest, source
   checkpoint and reproduction steps. Shadow-replay grants and fees before
   enabling the new routes.
3. Enable read-only views, reviewed grants, then one eligible market and
   test-token claims. If accounting or feed checks fail, pause new creation
   and reward approvals while keeping recovery paths available.

## P2 · Expansion after the pilot

| Milestone | Deliverable | Done when |
| --- | --- | --- |
| **M07a · More eligible markets** | Extend entitlements and maker scoring to public multi-outcome markets, then eligible clubs. Review onboarding separately from existing ClubCreatorGrant permissions. | Every enabled settlement path conserves fees, quote scoring handles complementary outcomes with evidence, and each club market has one agreed fee recipient and migration rule. |
| **M07b · Real esports fixtures** | Start with one game and an authorized provider. Normalize fixture, series and map IDs. Connect discovery, brackets and results to indexed pre-event markets. | Recorded fixtures replay deterministically through delays, forfeits, corrections and voids. Match-winner markets close before play. Map and tournament markets wait for tested rules and evidence. In-play follows later. |
| **M08 · Automated Team Picks** | Verify confirmed-lineup opening, friend challenges, public links, pool matching at kickoff and durable lineup and result evidence. Validate the existing 10, 50 and 100 test-USDC paths after provider and rollout approval. | One Devnet run proves same-tier pairing, retry-safe matching, unmatched refunds, winner payout after fees, draw and void refunds, and verified Arweave evidence. Keep rollout gated until operating costs, feed coverage and readiness are agreed. |
| **M09 · Funded launch review** | Assemble security review, data rights, jurisdictional review, operational monitoring, incident controls and pilot results for a separate go/no-go decision. | Approvals and rollback criteria are documented before real-money activation. Park the launch if any prerequisite remains open. |

## Later features and research

These tracks have separate acceptance criteria and sit outside the first
liquidity pilot.

| Track | Order and prerequisites | First acceptance check |
| --- | --- | --- |
| **Public creation and market design** | After reviewed creation works, design scoped self-service, invite-only markets outside clubs, and market proposals with quorum and one-time execution. Explore multi-winner payouts, atomic position switching and oracle resolution independently. | Unauthorized and duplicate creation is rejected, voted terms bind execution, and position switching enforces minimum sold, proceeds and received plus a maximum top-up without posting remainder orders. |
| **Live sports expansion** | Prove feed freshness and order delay/expiry first, then consider first-goalscorer and multi-outcome in-play markets. | Replays show every enabled order entry path respects the authoritative cutoff and recovery rules. |
| **Market browsing and multi-outcome UX** | Review the ten-market pagination request, trade-ticket calculations and worst-case eight-outcome transaction sizes. Consider staged creation if the measured packet budget requires it. | Filtered lists page without losing selection, quoted amounts match execution, and creation catches oversized transactions before wallet approval. |
| **Spot liquidity research** | Validate oracle identity, staleness and confidence, expose reference price and age, then benchmark a reference maker with inventory limits and circuit breakers. Evaluate a separate constant-product pool and off-chain routing after that. | Publish replay results for pricing, spread and depth, and measure compute, transaction size, account contention and recovery before on-chain coupling. |
| **Mobile wallet** | Extend passkey support to additional market and claim paths after ABI checks. Design linked-wallet or backup-passkey recovery and evaluate hybrid key recovery with SolQKit. Revisit full post-quantum authorization when network support and the wallet threat model allow it. | Verify enrollment, session expiry, fresh withdrawal approval and recovery on Devnet without granting withdrawal authority to a trading session key. |
| **Canton integration** | Keep Canton contracts, the Outcomia Canton indexer, CantonGrid and the Canton wallet separate. Validate an authorized remote source and package upgrades before enabling additional Canton views and P&L. | Prove party-scoped ingestion, typed queries, replay and revocation on the target profile before expanding the app flag. |
| **Deferred product scope** | Reality TV, live entertainment, cross-network liquidity, token issuance and a CLOB rewrite have no commitment in this release. | Define product, custody and resolution requirements before scheduling a new track. |

### Existing club tracks

- **Club rules M4–M6:**
  - **M4:** the $50 penalty for wrong outcomes.
  - **M5:** indexing of deposits, disputes and penalties.
  - **M6:** Canton parity.

  See [clubs](clubs.md#next-penalties-m4).
- **Club creation tracks:** only proven users and verified organizations should
  open clubs. The grant, admin approval page and badge are
  [live on Solana](clubs.md#who-can-open-a-club). Everything else here is
  planned: admins check the rules by hand, and the numbers are guidelines that
  aren't stored on-chain. Canton has no grants yet.

  | Track | Default rule | Check |
  | --- | --- | --- |
  | Leaderboard | Top 25 by realized P&L in resolved markets that closed in the last 30 days; at least 20 trades across 10 of them, and P&L above zero | Measured; admin approves |
  | Official | A verified business, team, media outlet, DAO or community | Apply with proof (domain TXT record, official social post, DAO multisig signature); admin approves |
  | Active member | First trade at least 30 days ago, active in 3 of the last 4 weeks, at least 40 trades across 15 markets and $500 volume | Measured; admin approves |
  | Forecaster | At least 30 decided markets, 60% of them won, and profitable overall | Measured; admin approves |
  | Graduated member | A member for 60+ days who is in the top 3 by club P&L (or top 10% in clubs over 30 members), endorsed by the owner; one endorsement per owner every 90 days | Application; admin approves |
  | Vouched | 3 vouchers who each qualified on another track 60+ days ago; one vouch per voucher every 90 days. A penalty on the new club within 90 days removes the vouchers' right to vouch for 180 days | Application; admin approves |
  | Creator | An individual with 10,000+ followers on one platform and an account at least a year old | Application; admin approves |
  | Stake | $1,000 locked (five times the public deposit minimum, separate from it) with a 30-day unlock, plus 14 days and 10 trades of activity | On-chain deposit |
  | Event | A club for a tournament, election or conference, running at most 60 days and closing 7 days after the event | Admin grant |

  - **Why these numbers:**
    - **Size:** top 25 and $500 volume are reachable while the user base is
      small. Raise them as it grows.
    - **Luck:** the minimum trade and market counts stop one lucky bet from
      qualifying.
    - **No Brier score:** trades show the price paid, not the trader's own
      forecast, so a Brier score can't be computed from them.
  - **Built:** track progress, the application form and the admin review queue
    ([clubs](clubs.md#who-can-open-a-club)).
  - **Not built:** the Stake track, per-category rankings, closing event clubs
    automatically, and penalties for vouchers.
  - **Enforcement:** `create_club` and `accept_club_ownership` check for an
    admin-issued grant (live). Granting stays manual: profit can be faked by
    trading between one person's wallets.
  - **Limits:** automatic tracks allow one club. Official and Creator allow the
    full per-owner limit (2 today).
  - **Keeping it:** eligibility is rechecked at each season end. Owners keep
    existing clubs if they drop below a threshold but can't open new ones. Two
    penalties within 90 days suspend creating clubs and club markets for 30
    days.
  - **Existing clubs:** clubs created before the tracks launch keep running. Their
    owners need to qualify before opening another one.
  - **Overlap:** the Creator track builds on CC4 attestations, and the Stake
    track builds on the CC4 stake and the M2a deposit.

- **Creator Clubs** (one product across Solana and Canton). CC1, public and open
  clubs, is live.

  | Step | Contracts | UI |
  | --- | --- | --- |
  | CC2 | Registry sync and indexing | Club search, topics, a club page for both chains |
  | CC3 | Club fee split in settlement (the fee share is live; this adds a fee breakdown and operator earnings) | Fees shown before a trade, operator earnings |
  | CC4 | Operator attestations (KYC) and stake with unbonding | Operator onboarding, verification and stake |
  | CC5 | Misconduct review and slashing | Report, evidence, decision and appeal |
  | CC6 | Hardening, audits, legal gating per jurisdiction | Eligibility notices, launch controls |

  - **Attestations:** chains store only attestations (provider, subject, level,
    expiry), never identity data.
  - **Slashing:** it requires published evidence, a response window, an
    independent review body and an appeal. Slashed funds go to affected members
    first.
  - **Proposed self-dealing rule:** fills where the operator is on either side
    earn no club share.
  - **Proposed resolution rule:** use an independent resolver for markets that
    pay the operator a fee.
  - **Open questions:** verification providers, stake tiers, who sits on the
    review body, the default fee split, and member verification for open clubs.
