# GameDay live

In-play markets on one real match: who scores first, then who scores next
from each score. Trading stops the moment something happens on the pitch,
each market settles as soon as its result is known, and the payout follows 15
minutes later. Admins and a bot they name run the markets; nobody else can.

## Markets

Markets open as the match goes. At kickoff the bot opens one pair, and after
each goal it opens the next pair for the new score. Each pair is two public
binary markets, one per team, registered on chain under the match's id in the
live feed (API-Football, or ESPN on devnet):

| Score | Pair |
| --- | --- |
| 0-0 at kickoff | `Spurs score first`, `Arsenal score first` |
| level, e.g. 1-1 | `Spurs take the lead from 1-1`, `Arsenal take the lead from 1-1` |
| one goal apart, e.g. 1-0 | `Arsenal equalise from 1-0`, `Spurs make it 2-0` |
| two or more apart, e.g. 2-0 | `Arsenal pull one back from 2-0`, `Spurs make it 3-0` |

A market is YES if the team scores the next goal from its score, and NO if the
other team does or regulation time ends first. So one pair is decided by each
goal, and the next pair opens once the quiet period after that goal has
passed. Pairs stop after the 6th goal.

Only regulation time counts. A market settles Invalid if the match is
abandoned, or if the score it starts from is taken back (a goal before it is
overturned). The rules document of each market says all of this and is on
Arweave.

## Program

`programs/outcomia/src/instructions/live_markets.rs`. Accounts:
`LiveOperator` at `["live_operator", key]` and `LiveMarket` at
`["live_market", market]` (market, fixture id, who registered it).

| Instruction | Who | What |
| --- | --- | --- |
| `add_live_operator`, `remove_live_operator` | active admin | name or remove a bot key |
| `register_live_prediction(fixture_id)` | the market's resolver, an active admin | make a public binary market live; its review delay must be at most 15 minutes, and its dispute window is set to 15 minutes |
| `pause_live_prediction` | admin or live operator | Open → Frozen at once |
| `cancel_live_order` | admin or live operator | while the market is not trading, cancel a resting order and refund its owner |
| `resume_live_prediction` | admin or live operator | Frozen → Open, before the close time, with no proposal and an empty book |
| `settle_live_prediction(outcome, evidence, correction)` | admin or live operator | stop trading and propose the result in one step, even before the close time; a correction replaces it during the review delay |

Finalizing is the usual permissionless `advance_prediction(2)` after the
review delay and the dispute window. A live operator never receives funds:
cancellations refund the order's owner, and settlement only stores a proposal.

Reopening needs an empty book so nobody trades against prices set before the
event. A goal taken back by VAR after it settled a market is corrected to
Invalid while the delay runs, as the rules say; trading had already stopped.

## App

- GameDay's match list is built by `/api/gameday/fixtures`
  (`app/lib/gameday-server.ts`): matches with live markets on chain, plus
  the matches `MATCH_MARKETS` (`app/lib/gameday-fixtures.ts`) links
  pre-match markets to. Teams, kickoff, live state and score come from ESPN;
  pre-match closing times come from the chain. A match whose live markets are
  registered shows up without a code change.
- Cards of matches with live markets show a third button, **GameDay live**.
  It is disabled until kickoff.
- `/gameday/match/<fixture id>` lists the fixture's live markets, read from
  chain, with their price and state: trading, paused, result in (with the
  payout time) or paid out. Markets still to be decided come first; settled
  ones are folded away below them.
- Admins and live operators also see the controls on that page: pause all,
  pause one, send back open orders, reopen, settle or correct with evidence.
  They are the manual fallback for the bot. Paid-out markets with no orders
  left drop out of that list.

## Bot

`app/scripts/gameday-live.mjs`, run from `app/`:

```sh
node scripts/gameday-live.mjs find 2026-12-07 39        # fixtures that day (league optional)
node scripts/gameday-live.mjs operator --send           # bot key, operator role, 0.5 SOL
node scripts/gameday-live.mjs markets <fixture> --send  # open the pair for the score now
node scripts/gameday-live.mjs run <fixture> --send      # follow the match
node scripts/gameday-live.mjs withdraw <fixture> <slug>… --send  # remove markets with no contracts
```

Opening a market uploads its rules to Arweave, creates and opens it with a
shared book, registers it as a live market of the fixture, and has two demo
makers rest a YES and a NO bid. `run` opens the pairs by itself; `markets` is
for opening the first pair before kickoff. `withdraw` stops trading on markets
that have issued no contracts, sends back their resting orders and settles
them Invalid, with a note as evidence.

Without `--send` it only simulates. It reads `API_FOOTBALL_KEY` from the
environment or `app/.env`; the bot key is `~/.config/solana/outcomia-live-bot.json`
(`BOT_KEY` to change it). With `LIVE_FEED=espn` it follows the match on ESPN's
public scoreboard instead and needs no key; fixture ids are then ESPN match
ids (`find` lists them; leagues are slugs such as `eng.1` or `esp.1`). That
feed is for devnet demos only. `SOLANA_RPC_URL` picks the RPC endpoint (public
devnet by default). The public endpoint rate-limits a bot during a match, so
the bot can use a backup: requests fall back to it on a 429, a server error or
no answer, and websocket subscriptions use it. Set `HELIUS_BACKUP_API_KEY` (a
second Helius key, in the environment or `app/.env`) to use Helius devnet, or
`SOLANA_RPC_BACKUP_URL` for any other endpoint; the URL wins when both are
set. Keep keys out of the repo. `run` polls the fixture every
`LIVE_POLL_SECONDS` (30):

1. A goal, a red card, a VAR event or a suspension pauses every trading
   market in one transaction.
2. Markets a goal decides are settled with the API response as Arweave
   evidence (lineups and statistics left out).
3. `LIVE_REOPEN_SECONDS` (60) after the last event, the markets it paused get
   their open orders sent back and reopen, and the pair for the new score
   opens.
4. At the end of regulation time what is left settles NO.
5. After each payout time it finalizes the market and sweeps its fees, and
   stops when every market is final.

If the evidence upload or the settle transaction fails (Turbo can refuse
uploads with 402 Payment Required), the bot pauses the decided markets that
still trade, logs `settle deferred` and tries again on the next poll. A
decided market is never reopened in the meantime, and the rest of the poll
still runs, so results already proposed are finalized on time.

`LIVE_FIXTURE_FILE` replaces the feed with a saved fixtures response, to
rehearse a match on devnet by editing the score and events by hand. Stop the
bot before settling by hand, or it will put the feed's result back.

**Limits.** API-Football updates live fixtures about every 15 seconds and the
bot polls every 30, so trading can stay open for up to a minute after a goal.
The free API plan allows 100 requests a day, which is not enough for a match
at this rate; ESPN has no quota but no guarantee either. Markets are binary for now; first-goalscorer markets need
lineups and are not created yet.

## Fantasy team picks

The **Team picks** tab at `/gameday/team` uses the indexer's PostgreSQL database
and the site's existing wallet sign-in. Each account can enter one free XI per
fixture. A public entry can be challenged by any signed-in player. An open
link is visible to anyone with the URL. A direct challenge shows up in the
recipient's board after sign-in with their Outcomia profile.

At the scheduled kickoff, entry and acceptance close. The indexer checks for
due draws every five seconds and pairs the remaining public entries and
private entries that opted in. An odd entry receives a bye. Other unanswered
invitations expire.

Apply the indexer migrations. Set `NEXT_PUBLIC_INDEXER_ENABLED=true` on the
site and point `INDEXER_API_URL` at that indexer. After both clubs confirm
their starters, an operator can register a
fixture from `app/`:

```sh
node scripts/gameday-register-fixture.mjs fixture.json
PGSERVICE=outcomia node scripts/gameday-register-fixture.mjs fixture.json --write
```

The input has `id` (the GameDay fixture ID), `title`, `kickoff` (ISO 8601
with timezone), and `starters` (22 entries). Each starter has `id`, `name`,
`number`, `position` (`GK`, `DEF`, `MID`, or `FWD`), and `club` (`home`
or `away`). Use the confirmed player IDs and the published kickoff.
Registration rejects an existing fixture ID so an entered contest retains
the roster players picked from.

Publish match stats from the official box score during play and after full time:

```sh
PGSERVICE=outcomia node scripts/gameday-publish-score.mjs score.json --write
```

Use `fixture`, a positive integer `revision`, `state` (`live` or `final`),
club goals (`home`, `away`), and `players`. Each registered starter needs a
row with `id`, `played` (boolean), `goals`, `assists`, `saves`, `yellow`, and
`red`. Club goals include substitutes and own goals. Published updates replace
the previous snapshot and appear automatically on the team page. Final scores
include clean sheets and show a win, loss or draw. Use `state: "void"` for an
abandoned fixture. Increase the revision to correct an earlier publication.
Omit `--write` to preview the points.

### Funded Solana fixtures

Register the confirmed lineup as above, then register the same fixture on
Solana with the paid rules document. Use the existing indexer and a wallet
with the active Outcomia admin role. Set `SOLANA_RPC_URL`,
`GAMEDAY_OPERATOR_KEY` (local keypair file), and the libpq connection
(`PGSERVICE` or the usual PostgreSQL environment variables).

```sh
node scripts/gameday-funded.mjs register FIXTURE FEE_BPS https://example.com/rules.json rules.json
node scripts/gameday-funded.mjs watch FIXTURE
```

Pick an explicit fixture fee up to 1,000 bps. Publish the exact rules file at
the supplied URL; the program pins its digest, the starting roster, kickoff,
fee, and operator. Registration refuses to convert a fixture that already
has free entries. Applying the indexer migrations and upgrading the Solana
program to this ABI must precede registration. Test the rollout with devnet
collateral before offering real stakes.

The wallet uses the existing USDC balance. It deposits only a shortfall, then
locks 10, 50, or 100 USDC. The program checks the selected XI and captain
against the confirmed positions. The indexer lists only entries whose
finalized Solana account matches the published lineup and terms.

A wallet can accept a compatible public entry or an invitation before
kickoff. The watcher pairs the remaining entries by tier during the
15-minute kickoff draw. An open link is unlisted in GameDay and the funded
entry is public on Solana. Targeted invites require the named wallet before
kickoff. The operator runs the draw off-chain, and the program enforces
same-tier pairing, opt-in and one match per entry. After the draw window,
unmatched entries can be refunded by anyone to the original wallet.
Unanswered invitations that did not opt in are refundable at kickoff.

After publishing the final score, put the exported score snapshot and its
fixture ID in an evidence document as `{"fixture":"FIXTURE","score":{...}}`.
Publish the exact document, then propose it:

```sh
node scripts/gameday-funded.mjs propose FIXTURE https://example.com/result.json result.json
node scripts/gameday-funded.mjs settle FIXTURE
node scripts/gameday-funded.mjs sweep FIXTURE
```

The designated resolver determines the on-chain result from both signed XIs.
The prediction engine gives it a 15-minute review delay. Once mature,
anyone can finalize, and the winner receives the combined stakes minus the
quoted fee. Draws and voids return both stakes in full, including if nobody
proposes within seven days. Fees are swept to the existing protocol
treasury. The watcher also retries draws, refunds, and mature settlement
after a restart.

### Automatic Team Picks worker

Apply the indexer migrations and run the worker on a persistent operator host
with Node 24, the app's npm dependencies and `psql`. Reuse the indexer's
PostgreSQL database through libpq. The app polls the indexer every 15 seconds.

```sh
export PGSERVICE=outcomia
export GAMEDAY_LEAGUE_IDS=39,140
export GAMEDAY_ENTRY_MODE=free
export GAMEDAY_ARCHIVE_KEY=/run/secrets/gameday-arweave.json
# Load API_FOOTBALL_KEY from the host's secret store first.
cd app
node scripts/gameday-worker.mjs
```

Choose API-Football league IDs with pre-match lineup coverage. The worker
refreshes today's and tomorrow's UTC schedules every five minutes. It checks
nearby fixtures every 30 seconds, starting one hour before kickoff. It verifies
both clubs, the fixture's kickoff and scheduled status, and 11 starters per
club before opening picks. Team Picks shows this schedule when it has managed
fixtures. Other GameDay tabs still use their previous feeds. Allow enough
API-Football requests for schedule and lineup polling.

For paid entry, set `GAMEDAY_ENTRY_MODE=paid`, `GAMEDAY_FEE_BPS`,
`GAMEDAY_RULES_URL`, `GAMEDAY_RULES_FILE`, `SOLANA_RPC_URL` and
`GAMEDAY_OPERATOR_KEY`. The URL and file contain the same published paid rules.
Use the correct chain and operator for that database. Entry opens after the
roster registration finalizes. A fixture's registered kickoff and roster are
pinned. If kickoff moves or starters change after paid entry opens, follow
the published contest rules and use the existing reviewed void workflow as
needed. Run one funded worker per database. The existing manual commands can
still operate fixtures that were registered manually.

The kickoff job freezes one document per fixture. It includes public-pool XIs
and commitments for private XIs, with no account names, recipient IDs or
invitation tokens. The free draw runs in the indexer. The paid worker draws
from Solana opt-ins by tier and retries refunds and settlement. Both proceed
while Arweave publication retries. Uploads use the existing Turbo signing path.
Fund the archive wallet's Turbo balance for documents above the free limit.

Continue publishing reviewed final stats and, for paid matchups, proposing
the result using the commands above. Once the free draw and final stats are
ready, or once all paid entries have finalized as matched or refunded and
all paid matchups have finalized, the worker publishes a second document.
It links to the kickoff upload and includes the reviewed score revision and
match outcomes. Paid results include Solana matchup addresses and the proposal
evidence references. Queuing the result locks the archived score revision, so
apply any required corrections before finalizing. The match board displays
both archive links after Turbo serves the exact uploaded bytes.
