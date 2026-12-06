# Roadmap

Planned work only. Nothing here is built unless it says so. Each item needs its
own design, tests and UI before it counts as done, and before starting one,
settle its permissions, backing, lifecycle and recovery rules.

## GameDay

Sports markets on the existing contracts. Built: the preview at `/gameday`
(with a penalty game you can play as shooter or goalkeeper), the list of real
devnet matches on it, and
[callouts](prediction-markets.md#callouts). Match pages are not built.

- **Lock before the action:** each market closes before the part of the match it
  predicts (match result at kickoff, second-half goals at half-time), so a data
  delay can't be traded on.
- **First:** match pages with markets that admins create by hand. No contract
  change.
- **Before automation:** M4 penalties, closing finished accounts, and an operator
  role narrower than protocol admin.
- **Team picks (preview at `/gameday/team`):** pick 11 of the 22 confirmed
  starters (1 goalkeeper, 4–5 defenders, 3–4 midfielders, 2–3 forwards) and a
  captain who scores double. Teams open when lineups are confirmed, about an
  hour before kickoff, and lock at kickoff. A team is posted for anyone to
  answer or sent to a friend; both sides stake the same and the higher points
  total takes both. The rules and scoring live in `app/lib/team-pick.ts`.
  - **Needs a contract change:** a head-to-head account holding both stakes and
    both teams, settled by a proposal of each side's points from the published
    match report, with the usual review and dispute window.
- **In-play trading:** [GameDay live](gameday-live.md) is built (live
  operator role, pause and resume, operator cancellation, settling before the
  close time, a match bot). Still to do: an order delay, order expiry,
  first-goalscorer markets and multi-outcome live markets.
- **Later, needing contract changes:** club GameDay
  ([#68](https://github.com/kunal171/outcomia/issues/68)).

## Clubs

- **Club rules M4–M6:**
  - **M4:** the $50 penalty for wrong outcomes.
  - **M5:** indexing of deposits, disputes and penalties.
  - **M6:** Canton parity.

  See [clubs](clubs.md#next-penalties-m4).
- **Multi-outcome club markets:** the same membership checks on multi-outcome
  books ([#68](https://github.com/kunal171/outcomia/issues/68)).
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
  - **No self-dealing:** fills where the operator is on either side earn no club
    share.
  - **Resolution:** operators shouldn't resolve markets they earn fees from.
  - **Open questions:** verification providers, stake tiers, who sits on the
    review body, the default fee split, and member verification for open clubs.

## Markets

- **Creation:**
  - **Permissionless creation:** today an active admin is needed; this would
    allow creation under protocol rules.
  - **Private (invite-only) markets:** outside clubs.
- **Governance:**
  - **Proposals and votes:** members propose markets and vote YES, NO or Abstain,
    with a configurable quorum, period and threshold.
  - **Execution:** an approved proposal is executed by a caller and must be bound
    to the voted parameters, once.
- **Outcomes:**
  - **Several winners:** multi-winner markets need a different payout model.
  - **Switching positions:** sell YES and buy NO in one transaction.
    - **Guard:** a final check on the minimum sold, net proceeds, minimum received
      and maximum extra spend. Any failure rolls everything back.
    - **Remainders:** neither leg posts a remainder.
- **Oracles:** a resolution adapter in place of the trusted resolver, without
  changing positions or books.

## Spot and liquidity research

Ordered phases from the original spot research plan:

1. **Oracle foundation:** Pyth behind a small adapter, with checks on staleness,
   confidence and the feed ID. (Pyth is now used for club deposits.)
2. **Reference prices on market pages:** oracle price and age, spread, depth.
3. **Reference market maker:** an off-chain TypeScript service that quotes around
   the oracle, with inventory limits.
4. **Monitoring:** circuit breakers in the maker (stale oracle, wide spread,
   failure rate), plus dashboards built from indexer data.
5. **Constant-product AMM:**
   - **Design:** separate pool accounts with LP shares and fees, built in small
     feature branches.
   - **Routing:** an off-chain router across the CLOB and the AMM, before any
     on-chain coupling.
6. **Benchmarks:** compute, transaction size, account counts and contention, for
   each component and for hybrid transactions.

## Platform

- **Canton indexing:** a Canton indexer on TestNet, once CantonGrid supports
  remote sources. This unblocks Canton P&L ([profiles](profiles.md)).
