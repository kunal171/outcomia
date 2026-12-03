# Security headers

Set for every route in `app/next.config.ts` from `app/lib/security-headers.ts`.

## Enforced

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `frame-ancestors 'none'; base-uri 'self'; object-src 'none'` | No framing of wallet approval pages; no `<base>` or plugin tricks. |
| `X-Frame-Options` | `DENY` | Same, for older browsers. |
| `X-Content-Type-Options` | `nosniff` | No MIME sniffing. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Other sites see the origin only. |
| `Permissions-Policy` | camera, microphone, geolocation, payment, usb off | The app uses none of them. |

`x-powered-by` is off.

## Report-only

`Content-Security-Policy-Report-Only` holds the full policy: scripts from the
app and Google Tag Manager, connections to the app, devnet RPC, the RPC URLs
in `NEXT_PUBLIC_SOLANA_*`, Pyth Hermes, Arweave/Turbo and GA4. Violations
show in the browser console as `[Report Only] Refused to …`; nothing is
blocked.

The public pages load with no violations. Before enforcing it:

1. Connect each supported wallet and run a deposit, an order, a rules upload
   and a callout; add any origin the console reports.
2. Replace `'unsafe-inline'` in `script-src` with per-request nonces.
3. Rename the header to `Content-Security-Policy`.

Tests: `npm run test:headers`.
