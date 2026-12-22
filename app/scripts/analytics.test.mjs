import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { loadTypeScript } from "./support/typescript.mjs";

const a = loadTypeScript(new URL("../lib/analytics.ts", import.meta.url));
const va = loadTypeScript(new URL("../lib/vercel-analytics.ts", import.meta.url));
const tracking = loadTypeScript(
  new URL("../lib/transactions/tracking.ts", import.meta.url),
);
const status = loadTypeScript(
  new URL("../lib/transactions/status.ts", import.meta.url),
);
const idl = JSON.parse(
  readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);

// Objects built inside the TypeScript sandbox come from another realm, so
// compare plain copies instead.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Base58 text of any length (no 0, O, I or l), so fixtures look like real addresses.
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (length) =>
  Array.from({ length }, (_, i) => BASE58[(i * 7) % BASE58.length]).join("");

test("Vercel page views preserve public paths and group public market details", () => {
  const origin = "https://outcomia.com";
  const event = { type: "pageview", url: `${origin}/predictions/multi/${base58(44)}?wallet=secret#order` };
  assert.equal(va.vercelAnalyticsPath("/gameday/team"), "/gameday/team");
  assert.equal(va.vercelAnalyticsPath("/predictions/multi"), "/predictions/multi");
  assert.equal(va.vercelAnalyticsPath(`/canton/markets/${base58(44)}`), "/canton/markets/[marketId]");
  assert.deepEqual(plain(va.vercelPageView(event, origin, "https://example.com/")), {
    type: "pageview",
    url: `${origin}/predictions/multi/[address]`,
  });
});

test("Vercel drops private routes, custom events, and full referrers", () => {
  const origin = "https://outcomia.com";
  for (const path of [
    "/profile", "/sign-in/passkey", "/wallet/access", "/orders", "/gameday/challenges",
    "/predictions/new", "/predictions/multi/new", "/markets/new",
    `/markets/${base58(44)}/settings`, `/u/${base58(44)}`,
    `/clubs/${base58(44)}`, "https://example.com/about", "http://[",
  ]) {
    assert.equal(va.vercelPageView({ type: "pageview", url: path }, origin, ""), null, path);
  }
  assert.equal(va.vercelPageView({ type: "event", url: "/" }, origin, ""), null);
  assert.equal(
    va.vercelPageView({ type: "pageview", url: "/" }, origin, `${origin}/?wallet=secret`),
    null,
  );
});

test("the measurement ID must look like G-XXXX", () => {
  assert.equal(a.parseMeasurementId(undefined), null);
  assert.equal(a.parseMeasurementId(""), null);
  assert.equal(a.parseMeasurementId("UA-123456-1"), null);
  assert.equal(a.parseMeasurementId("G-abc123"), null);
  assert.equal(a.parseMeasurementId("G-ABC"), null);
  assert.equal(a.parseMeasurementId("G-ABCD1234"), "G-ABCD1234");
  assert.equal(a.parseMeasurementId(" G-ABCD1234\n"), "G-ABCD1234");
});

test("analytics stays off when no measurement ID is configured", () => {
  assert.equal(a.GA_MEASUREMENT_ID, null);
  assert.equal(a.analyticsEnabled, false);
});

test("sanitizeParams drops keys that name identifiers or contact details", () => {
  const clean = a.sanitizeParams({
    wallet_address: "x",
    pubkey: "x",
    public_key: "x",
    tx_signature: "x",
    owner_email: "x",
    party: "x",
    kind: "place_prediction_order",
  });
  assert.deepEqual(plain(clean), { kind: "place_prediction_order" });
});

test("sanitizeParams drops values holding a Canton party ID or an email", () => {
  const clean = a.sanitizeParams({
    party_label: "alice::12200a0b1c2d3e4f5a6b7c8d9e0f",
    note: "write to someone@example.com today",
    kind: "trade",
  });
  assert.equal(clean.party_label, undefined, "a party ID must be dropped");
  assert.equal(clean.note, undefined, "an email must be dropped");
  assert.equal(clean.kind, "trade", "ordinary values are kept");
});

test("sanitizeParams drops values that are addresses or signatures wherever they sit", () => {
  const clean = a.sanitizeParams({
    location: base58(44),
    error_code: base58(88),
    note: `Order ${base58(44)} filled`,
    wallet_name: "Phantom",
    message: "Not enough free balance for this order.",
  });
  assert.deepEqual(plain(clean), {
    wallet_name: "Phantom",
    message: "Not enough free balance for this order.",
  });
});

test("sanitizeParams keeps numbers and booleans and drops undefined or non-finite numbers", () => {
  const clean = a.sanitizeParams({
    count: 3,
    ok: false,
    missing: undefined,
    bad: Number.NaN,
  });
  assert.deepEqual(plain(clean), { count: 3, ok: false });
});

test("sanitizeParams truncates text to 100 characters", () => {
  const long = "word ".repeat(40);
  assert.equal(a.sanitizeParams({ text: long }).text.length, 100);
  const exact = "word ".repeat(20);
  assert.equal(a.sanitizeParams({ text: exact }).text, exact);
});

test("sanitizePagePath masks identifiers and keeps route words", () => {
  const cases = [
    ["/", "/"],
    ["/predictions", "/predictions"],
    [`/predictions/${base58(44)}`, "/predictions/:id"],
    ["/predictions/multi/new", "/predictions/multi/new"],
    ["/u/alice::1220abcdef/edit", "/u/:id/edit"],
    [`/canton/markets/${base58(44)}`, "/canton/markets/:id"],
  ];
  for (const [input, expected] of cases)
    assert.equal(a.sanitizePagePath(input), expected, input);
});

test("trackEvent, trackPageView and trackCta are silent without a browser or gtag", () => {
  assert.doesNotThrow(() => a.trackEvent("cta_clicked", { location: "hero" }));
  assert.doesNotThrow(() => a.trackPageView("/predictions"));
  assert.doesNotThrow(() => a.trackCta("hero"));
  assert.equal(a.trackEvent("faucet_claimed", { network: "solana" }), undefined);
});

test("a transaction is labelled with the Outcomia instruction it contains", () => {
  const [first] = idl.instructions;
  const programId = new PublicKey(idl.address);
  const data = Buffer.from([...first.discriminator, 0, 0, 0, 0]);
  const transaction = new Transaction().add(
    new TransactionInstruction({ keys: [], programId, data }),
  );
  assert.equal(tracking.transactionKind(transaction), first.name);

  const versioned = {
    message: {
      compiledInstructions: [{ data: Uint8Array.from(first.discriminator) }],
    },
  };
  assert.equal(tracking.transactionKind(versioned), first.name);

  const unknown = new Transaction().add(
    new TransactionInstruction({
      keys: [],
      programId,
      data: Buffer.from([1, 2, 3]),
    }),
  );
  assert.equal(tracking.transactionKind(unknown), tracking.UNKNOWN_KIND);
});

test("a transaction keeps the kind it began with for analytics", () => {
  const id = status.beginTransaction("place_prediction_order");
  status.updateTransaction(id, { stage: "signing" });
  assert.equal(status.currentTransaction().kind, "place_prediction_order");
  status.dismissTransaction(id);
});
