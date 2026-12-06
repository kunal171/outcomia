# GameDay live

In-play markets on one real match: who scores the next goal, an equaliser, a
2-0, another goal. Trading stops the moment something happens on the pitch,
each market settles as soon as its result is known, and the payout follows 15
minutes later. Admins and a bot they name run the markets; nobody else can.

## Markets

Each match gets eight public binary markets, registered on chain under the
match's id in the live feed (API-Football, or ESPN on devnet):

| Market | YES | NO |
| --- | --- | --- |
| `<team> score the 1st / 2nd / 3rd goal` (one per team) | that goal counts for the team | it counts for the other team, or regulation time ends with fewer goals |
| `2 or more goals`, `3 or more goals` | the match reaches that many goals | regulation time ends with fewer |

So at 1-0 the trailing team's 2nd-goal market is "will they equalise", the
leading team's is "2-0", and `2 or more goals` is "another goal". Only
regulation time counts. An abandoned match settles Invalid. The rules document
of each market says all of this and is on Arweave.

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
  payout time) or paid out.
- Admins and live operators also see the controls on that page: pause all,
  pause one, send back open orders, reopen, settle or correct with evidence.
  They are the manual fallback for the bot.

## Bot

`app/scripts/gameday-live.mjs`, run from `app/`:

```sh
node scripts/gameday-live.mjs find 2026-12-07 39        # fixtures that day (league optional)
node scripts/gameday-live.mjs operator --send           # bot key, operator role, 0.5 SOL
node scripts/gameday-live.mjs markets <fixture> --send  # create, open, register, seed bids
node scripts/gameday-live.mjs run <fixture> --send      # follow the match
```

Without `--send` it only simulates. It reads `API_FOOTBALL_KEY` from the
environment or `app/.env`; the bot key is `~/.config/solana/outcomia-live-bot.json`
(`BOT_KEY` to change it). With `LIVE_FEED=espn` it follows the match on ESPN's
public scoreboard instead and needs no key; fixture ids are then ESPN match
ids (`find` lists them; leagues are slugs such as `eng.1` or `esp.1`). That
feed is for devnet demos only. `run` polls the fixture every
`LIVE_POLL_SECONDS` (30):

1. A goal, a red card, a VAR event or a suspension pauses every trading
   market in one transaction.
2. Markets a goal decides are settled with the API response as Arweave
   evidence (lineups and statistics left out).
3. `LIVE_REOPEN_SECONDS` (60) after the last event, the markets it paused get
   their open orders sent back and reopen.
4. At the end of regulation time what is left settles NO.
5. After each payout time it finalizes the market and sweeps its fees, and
   stops when every market is final.

`LIVE_FIXTURE_FILE` replaces the feed with a saved fixtures response, to
rehearse a match on devnet by editing the score and events by hand. Stop the
bot before settling by hand, or it will put the feed's result back.

**Limits.** API-Football updates live fixtures about every 15 seconds and the
bot polls every 30, so trading can stay open for up to a minute after a goal.
The free API plan allows 100 requests a day, which is not enough for a match
at this rate; ESPN has no quota but no guarantee either. Markets are binary for now; first-goalscorer markets need
lineups and are not created yet.
