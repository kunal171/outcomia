# Price markets (CoinGecko)

A price market asks whether an asset's price will be above or below a strike at
a set hour, for example "Will Solana (SOL) trade above 150 USD at 31 Dec 2026,
00:00 UTC?". It is an ordinary binary prediction market. The difference is that
its rules name one exact CoinGecko data point, so anyone can work out the
outcome and check the resolver's proposal.

Built from 1 December 2026 as a separate feature. It changes nothing in the
Solana program, the order book or resolution.

## How CoinGecko API is used

| Where | What | Endpoint |
| --- | --- | --- |
| Create form, "Start from a price" | Find a coin by name or symbol | `/search` |
| Create form | Find a Solana token by mint. A token with a CoinGecko coin id settles on that coin; a long-tail token settles on its deepest pool. | `/onchain/networks/solana/tokens/{mint}` and `/onchain/networks/solana/tokens/{mint}/pools` |
| Create form and market page | Live price, 24h change and a 7-day hourly chart against the strike | `/coins/{id}/market_chart` (`days=7`), or `/onchain/networks/solana/pools/{pool}/ohlcv/hour` |
| Market lists (public and club) | The live price and its distance from the strike, on each price market's card | `/coins/{id}/market_chart` (`days=7`), or the pool's hourly OHLCV, shared with the market page through the cache |
| Market page, "Price history" | How often the needed move happened over past periods as long as the time left; the price on the same date in past years; the observation month's low and high in past years. Daily prices since 2013 for the oldest coins, cached 6 hours. Display only. | `/coins/{id}/market_chart/range` from 28 Apr 2013 to today, or `/onchain/networks/solana/pools/{pool}/ohlcv/day` (up to 1000 days) |
| Market page, after the observation time | The settlement price the rules name, and the outcome it implies | `/coins/{id}/market_chart/range`, or the pool's hourly OHLCV |

The data drives the product: the strike suggestion, the market name and rules,
the live "if it settled now" reading, and the settlement evidence all come from
CoinGecko. Every place that shows the data carries CoinGecko's attribution,
next to the data: "Price data provided by CoinGecko" for coins, and "On-chain
data provided by GeckoTerminal" for pool prices. Both are links, as the
[attribution guide](https://brand.coingecko.com/resources/attribution-guide)
asks. The market page panel and every list card also carry a "Powered by
CoinGecko API" link.

A list card loads a market's rules only when its name has the price-market
shape (`SOL above $150 on …`), and shows the price only when the rules match
the on-chain hash, so other markets cost nothing.

Existing BTC, ETH, and SOL price markets whose verified rules cite CoinGecko
also show a price analysis panel on binary and multi-outcome detail pages.
It shows current prices, 24-hour changes, seven-day charts, and calendar
history from CoinGecko's available daily prices. The date and month come
from the trading close in UTC, or from the observation time in a verified
price reference. On a market with several assets, each asset's price
history opens separately. The market's published rules define settlement.
Strike comparisons require a structured binary price reference.

### Settlement rules

The rules are fixed when the market is created, written in plain English, and
tested in `app/scripts/coingecko.test.mjs`.

- **Observation time:** always the top of a UTC hour. CoinGecko keeps hourly
  points for a long time, so the same request gives the same answer whether it
  is read an hour or months later. Checked against the live API: the 5-minute
  and hourly series agree on the value at the top of the hour.
- **Coins:** the `prices` point timestamped exactly at the observation time in
  `/coins/{id}/market_chart/range?vs_currency=usd&from=<t-3600>&to=<t>&precision=full`.
  If that point is missing, the latest point in the hour before it. If there is
  none, the market resolves Invalid.
- **Long-tail Solana tokens:** the close of the hourly candle that ends at the
  observation time, in the pool fixed at creation, from
  `/onchain/networks/solana/pools/{pool}/ohlcv/hour` with
  `include_empty_intervals=true`. A quiet pool carries its last close forward
  for up to 24 hours; past that, or if the pool is no longer tracked, the market
  resolves Invalid.
- **Strict comparison:** a tie with the strike resolves NO. Prices are compared
  as exact decimal strings. CoinGecko returns long-tail prices such as `2.08e-7`
  as JSON numbers, so they are converted to decimals first.
- **Timing:** trading closes an hour before the observation time, because the
  price is nearly known by then and late trades would only pick off resting
  orders. The settlement price is read 15 minutes after the observation time,
  which is also the earliest proposal time.
- **Final within the hour:** a public price market is created with a 15-minute
  review delay and its own 30-minute dispute window
  (`set_market_dispute_window`), so a proposal at +15 minutes is final at +45
  minutes. Disputes work as usual inside that window.

  | Time | Step |
  | --- | --- |
  | T − 1 h | Trading closes |
  | T + 15 min | The point is final; the outcome is proposed with the evidence |
  | T + 45 min | The window ends; anyone finalizes and winners redeem |
- **Settlement runner (devnet):** `app/scripts/devnet-price-markets.mjs settle
  --send --loop` proposes from the CoinGecko point the rules name (evidence on
  Arweave) and finalizes when the window ends. `create --send` makes the daily
  slate.
- **Resolution follows the normal flow.** The resolver proposes as usual. The market page
  shows the price the rules point to, so the proposal can be checked during the
  review period.

## How Solana is used

- **The market is a Solana program account.** Trading, custody, resolution and
  payouts all run through the Outcomia program on Solana.
- **The terms are committed on-chain.** The settlement reference (asset, pool,
  strike, comparator and observation time) is stored in the rules document under
  `additionalRules.priceReference`. That document is uploaded to Arweave, and
  its SHA-256 is stored in the market account. The market page only shows a
  price reference when the document matches that on-chain hash.
- **Long-tail tokens are Solana tokens.** They are found by SPL mint, and they
  settle on a Solana DEX pool (Raydium, Orca, Meteora and others).

## Pieces

| File | Role |
| --- | --- |
| `app/lib/coingecko/price-reference.ts` | Reference type and validator, rules wording, outcome |
| `app/lib/coingecko/settlement.ts` | Picks the settlement point; chart series |
| `app/lib/coingecko/decimal.ts` | Exact decimals from JSON numbers |
| `app/lib/coingecko/builder.ts` | Builder choices to a rules draft |
| `app/lib/coingecko/server.ts` | Server-only client: plan, key header, cache, dedupe |
| `app/lib/coingecko/budget.ts` | Caps on calls that reach CoinGecko |
| `app/lib/coingecko/routes.ts` | `/api/market-data/{search,quote,settlement}`: validation, per-client limit, caching |
| `app/components/price-reference/` | Builder, market-page panel, list-card price line, sparkline |

The browser never sees the API key. It calls the app's routes, which accept only
a coin id or a Solana mint and pool address, checked against strict patterns.
Settled points are cached for a day. Live quotes are cached for a minute, at the
edge and on the server.

**Quota.** Requests for many different coins or hours would all miss the cache,
so calls that reach CoinGecko are capped: 60 a minute per server instance, and
10,000 a UTC day across all instances (counted in the Upstash store the RPC
proxy uses; without Upstash only the per-instance cap applies). Over the cap,
the routes answer "unavailable" like a rate limit. If Redis fails, the
per-instance cap still applies.

## Configuration

| Variable | Meaning |
| --- | --- |
| `COINGECKO_API_KEY` | Server only. Paid plans such as Analyst use `pro-api.coingecko.com` with `x-cg-pro-api-key`. |
| `COINGECKO_API_PLAN` | Set to `demo` for a free Demo key (`api.coingecko.com`, `x-cg-demo-api-key`). Leave empty for a paid key. |
| `COINGECKO_CALLS_PER_MINUTE` | Upstream calls per server instance per minute. Default 60. |
| `COINGECKO_CALLS_PER_DAY` | Upstream calls per UTC day across instances, with `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. Default 10,000 (about 300k a month). |

Without a key, the app uses the public API, with GeckoTerminal's public API for
onchain data. That works, but it is rate limited, so live prices can show as
unavailable at busy times. Trading is never blocked.

## Checks

```sh
cd app && node scripts/coingecko.test.mjs
```

The tests cover:
- exact decimals and comparison;
- reference validation;
- the rules wording;
- coin and pool settlement picking, including gaps and quiet pools;
- plan and header selection;
- caching, and rate limits that are not cached;
- mint lookup;
- route validation and the per-client limit;
- a round trip through the real rules serializer.
