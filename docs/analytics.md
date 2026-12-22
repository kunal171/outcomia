# Analytics

Outcomia measures page views, wallet connections, transactions and faucet
claims with Google Analytics 4 (GA4). GA4 is off unless
`NEXT_PUBLIC_GA_MEASUREMENT_ID` holds a valid ID (`G-` followed by letters and
digits). Set it in `app/.env.local`, then restart `npm run dev` or rebuild.

## Vercel Web Analytics

Enable Web Analytics on the Vercel project and deploy. The app sends public
page views on production deployments. Preview deployments and local development
send no Vercel Analytics events.

Public detail pages are grouped under route patterns such as
`/predictions/[address]`. The integration drops query strings and fragments
and skips private pages such as wallet, sign-in and order history. Production
referrers contain only the origin. If the browser retained a full referrer,
the page view is skipped.

## GA4 tools

- **GA4 with gtag.js**, loaded by `next/script` after the page is interactive:
  [`components/google-analytics.tsx`](../app/components/google-analytics.tsx).
- **Consent Mode v2** defaults, set before gtag.js loads (see [Consent](#consent)).
- **Event helpers** in [`lib/analytics.ts`](../app/lib/analytics.ts):
  `trackEvent`, `trackPageView`, `trackCta` and the pure `sanitizeParams`.
- **Transaction events** from the status system:
  [`lib/transactions/tracking.ts`](../app/lib/transactions/tracking.ts).

## Events

| Event | Sent when | Parameters | Trigger in code |
| --- | --- | --- | --- |
| `page_view` | First load, and each route change | `page_path` | `RouteViews`, on pathname change |
| `wallet_connected` | A wallet the user picked connects | `network` (`solana` or `canton`), `wallet_name` | `NetworkWalletProvider`, once the chosen wallet is connected. Silent restores after a reload do not count |
| `transaction_submitted` | The wallet approved and the app starts sending | `kind` | Transaction stage becomes `sending` |
| `transaction_confirmed` | The transaction confirmed on chain | `kind` | Stage becomes `confirmed` |
| `transaction_failed` | A transaction failed at any stage | `kind`, `error_code` | Stage becomes `failed`, including checks that stop before the wallet opens |
| `faucet_claimed` | The faucet returned a transaction signature | `network` (`solana`) | Success in `faucet-page.tsx`, `server-test-faucet.tsx` and `test-usdc-faucet.tsx` |
| `cta_clicked` | A call to action is clicked | `location` | The landing page "Launch app" buttons: `location` is `landing_nav`, `landing_hero`, `landing_features` or `landing_final` |

Every event also carries `page_location` and `page_title`, and `page_referrer`
when there is one. All three are reduced to the origin and masked path, with
no query string or hash.

**`kind`** is the Outcomia instruction name, such as `place_prediction_order`,
read from the transaction's 8-byte instruction discriminator. It is `unknown`
when no Outcomia instruction is found. That includes failures raised before a
transaction is built.

**`error_code`** is the program's error name when the program rejected the
transaction, such as `InsufficientFreeBalance`. Otherwise it is the stage the
transaction stopped at: `checking_failed`, `signing_failed` (usually a wallet
cancellation) or `sending_failed`.

**`page_path`** keeps only route words such as `predictions`, `multi` and
`edit`. Identifiers become `:id`, so `/predictions/<market address>` is sent
as `/predictions/:id`.

## PII policy

Wallet addresses, transaction signatures and emails must never reach GA.

- `sanitizeParams` drops any parameter whose key matches
  `address|pubkey|public_key|signature|email|party`, case-insensitive.
- It drops any value that contains a run of 32 or more base58 characters. That
  covers Solana addresses (32–44 characters) and signatures (64–88).
- It drops any value that contains a Canton party ID (`name::` followed by a hex
  fingerprint) or an email address. Page titles go through the same check.
- It cuts text values to 100 characters, the GA4 limit.
- Query strings and hashes are never sent. Page URLs go out only as origin
  plus masked path.
- Raw error text, program logs and wallet messages are never sent. Only the
  program error name or a stage category is.
- On every route change, `syncPageContext` sets the masked URL, referrer and
  title as tag defaults (`gtag('set', …)`), so hits GA collects on its own
  (scrolls, outbound clicks, downloads) carry masked values too.
- **GA4 admin setting:** in the web data stream's Enhanced measurement, turn
  off **Page changes based on browser history events**. The app sends its own
  masked `page_view` on each route change, and the automatic one would both
  double-count and send the raw URL.
- A new event or parameter needs a review of this page before it ships.

## Consent

- Consent Mode v2 defaults are `ad_storage`, `ad_user_data` and
  `ad_personalization` set to `denied`. `analytics_storage` is `granted`.
- In the EEA, the UK and Switzerland, `analytics_storage` defaults to `denied`
  as well (a regional consent default). The app has no consent banner yet, so
  visitors there set no analytics cookies; GA receives only cookieless
  consent-mode pings.
- Elsewhere `analytics_storage` is `granted` from the first visit.
- To count those regions fully, add a banner that calls
  `gtag('consent', 'update', …)` when the user agrees.

## Verify in DebugView

1. Set the ID, restart or rebuild, and open the site.
2. In GA4, open **Admin → DebugView**. Turn on debug mode with the Google
   Analytics Debugger extension or Tag Assistant. Alternatively, add
   `debug_mode: true` to the config temporarily.
3. Load a page. Expect `page_view` with a `page_path` such as `/predictions/:id`
   and that page's own title. The page view waits up to one second for a
   route's title to arrive.
4. Connect a wallet. Expect `wallet_connected` with `network` and `wallet_name`.
5. Send a transaction. Expect `transaction_submitted`, then
   `transaction_confirmed`, each with `kind`. Cancel one in the wallet and
   expect `transaction_failed` with `error_code: signing_failed`.
6. Open a URL with an address in the path, such as `/u/<address>?x=1`. Check
   that `page_location` shows `:id` and no query string.
7. Check each event's parameters. No value should be a base58 address or
   signature.

Custom events and parameters appear in GA4 only after they are received, and
parameters must be registered as custom dimensions before reports show them.
Register `page_path`, `kind`, `network`, `wallet_name`, `error_code` and
`location`.

## Conversions

Mark these as key events in **Admin → Events** once they have been received:

- `wallet_connected`: people who connect a wallet.
- `transaction_confirmed`: transactions that settle on chain.

`faucet_claimed` is a useful secondary signal on devnet, but it is not a
conversion.

## Tests

`npm run test:analytics` covers the ID rules, parameter sanitizing,
`sanitizePagePath`, the no-op paths and the instruction kind. It runs with
analytics disabled, so the sending path is checked only in a browser with a
real measurement ID.
