#!/usr/bin/env node
// Devnet demo activity: real trades on the demo markets so charts have history.
//
// Each round picks the next demo market, moves its price by a small random
// walk (0.01 steps, 0.02–0.98, pulled back toward where it started), then:
//   1. the seller splits complete sets so it holds the contracts it sells,
//   2. a maker bids at the new price,
//   3. the seller sells into that bid.
// Wallets are the demo makers/taker from the git-ignored demo-markets folder.
// Gaps are random: mostly minutes, sometimes a short burst or a quiet stretch,
// slower at night. The bid rests for a random time before the sale. Markets are
// reloaded every round, so new ones join and closed ones drop out.
// Usage: SOLANA_RPC_URL=… MINUTES=180 node scripts/devnet-market-activity.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTypeScript } from "./support/typescript.mjs";

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");
const m = loadTypeScript(new URL("../lib/multi-outcome.ts", import.meta.url));
const sh = loadTypeScript(new URL("../lib/shared.ts", import.meta.url));
const o = loadTypeScript(new URL("../lib/outcomia.ts", import.meta.url));
const pr = loadTypeScript(new URL("../lib/prediction.ts", import.meta.url));

const root = fileURLToPath(new URL("../../", import.meta.url));
const readReport = () =>
  JSON.parse(
    fs.readFileSync(
      path.join(root, "target/devnet/demo-markets-result.json"),
      "utf8",
    ),
  );
const secrets = JSON.parse(
  fs.readFileSync(
    path.join(
      root,
      "target/deploy-history/2026-11-23-demo-markets/wallets.json",
    ),
    "utf8",
  ),
);
const [m1, m2, m3, m4, seller] = secrets.map((s) =>
  Keypair.fromSecretKey(Uint8Array.from(s)),
);
const makers = [m1, m2, m3, m4];
const rpc = process.env.SOLANA_RPC_URL;
if (!rpc?.startsWith("https://")) throw new Error("Set SOLANA_RPC_URL");
const conn = new Connection(rpc, "confirmed");
const idl = JSON.parse(
  fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const programFor = (kp) =>
  new Program(
    idl,
    new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }),
  );
const P = programFor(m1);
const TICK = 10_000; // 0.01 of a 6-decimal token
const price = (p) => new BN(Math.round(p * 100) * TICK);
const deadline = process.env.UNTIL
  ? Date.parse(process.env.UNTIL)
  : Date.now() + Number(process.env.MINUTES ?? 180) * 60_000;
const feeBps = (
  await P.account.protocolConfig.fetch(o.deriveProtocolConfigPda())
).takerFeeBps;

const gauss = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) *
  Math.cos(2 * Math.PI * Math.random());
/** Next price: mean-reverting random walk with occasional jumps, 0.02–0.98. */
function walk(p, anchor) {
  const jump = Math.random() < 0.06 ? gauss() * 0.05 : 0;
  const next = p + (anchor - p) * 0.08 + gauss() * 0.012 + jump;
  return Math.min(0.98, Math.max(0.02, Math.round(next * 100) / 100));
}
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
/** Seconds to the next trade: log-normal around five minutes. */
function gap() {
  const roll = Math.random();
  let s = Math.exp(Math.log(290) + gauss() * 0.75);
  if (roll < 0.12)
    s = 25 + Math.random() * 60; // burst
  else if (roll < 0.17) s = 1500 + Math.random() * 2400; // quiet stretch
  if (new Date().getHours() < 7) s *= 2;
  return Math.min(4200, Math.max(20, s));
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function send(ixsOrTx, signers) {
  const tx =
    ixsOrTx instanceof Transaction
      ? ixsOrTx
      : new Transaction().add(...ixsOrTx);
  try {
    return await sendAndConfirmTransaction(conn, tx, signers, {
      commitment: "confirmed",
    });
  } catch (cause) {
    // Landed after the blockhash expired: treat a confirmed signature as success.
    const sig = cause?.signature;
    const status = sig
      ? (await conn.getSignatureStatus(sig, { searchTransactionHistory: true }))
          .value
      : null;
    if (status && !status.err) return sig;
    throw cause;
  }
}

// Market state: current price per outcome and the anchor it reverts to.
const markets = [];
const closed = new Set();
async function loadMarkets() {
  const now = Date.now() / 1000;
  for (let i = markets.length; i--;)
    if (markets[i].closes < now + 600) markets.splice(i, 1);
  const seeded = readReport();
  for (const [slug, rec] of Object.entries(seeded.markets)) {
    if (!rec.address || closed.has(slug)) continue;
    if (markets.some((t) => t.slug === slug)) continue;
    // A market joins once its first seeded trade is recorded.
    if (!seeded.steps.some((x) => x.label.startsWith(`${slug}: taker buys`)))
      continue;
    await sleep(4); // the public RPC limits reads
    const key = new PublicKey(rec.address);
    if (rec.kind === "binary") {
      const snap = await sh.readSharedBook(P, key);
      if (!snap) continue;
      const bid = snap.book.bestPrices[0];
      const p = bid ? Math.min(0.97, bid.toNumber() / 1e6 + 0.02) : 0.5;
      const market = await P.account.predictionMarket.fetch(key);
      if (!("open" in market.status) || market.closeTs.toNumber() < now + 600) {
        closed.add(slug);
        continue;
      }
      markets.push({
        slug,
        closes: market.closeTs.toNumber(),
        kind: "binary",
        key,
        market,
        prices: [p],
        anchors: [p],
      });
    } else {
      const mk = await m.multiAccounts(P).multiOutcomeMarket.fetch(key);
      if (!("open" in mk.status) || mk.terms.closeTs.toNumber() < now + 600) {
        closed.add(slug);
        continue;
      }
      const b = await m.readMultiBook(P, key);
      const n = mk.terms.outcomeLabels.length;
      const prices = Array.from({ length: n }, (_, i) => {
        const head = b.book.heads[m.slot(i, "bid")];
        return head
          ? Math.min(0.95, head.price.toNumber() / 1e6 + 0.02)
          : 1 / n;
      });
      markets.push({
        slug,
        closes: mk.terms.closeTs.toNumber(),
        kind: "multi",
        key,
        mk,
        n,
        prices,
        anchors: [...prices],
      });
    }
  }
}
await loadMarkets();
console.log(
  `markets: ${markets.length}, until ${new Date(deadline).toISOString()}`,
);

/** Free shared collateral of a wallet, in whole tokens (6 decimals). */
async function freeCollateral(owner, mint) {
  const b = await sh
    .sharedAccounts(P)
    .assetBalance.fetchNullable(sh.assetBalancePda(owner, mint));
  return b ? b.free.toNumber() / 1e6 : 0;
}
/** The taker sells while it has collateral; otherwise a maker other than the
 * buyer does, so one drained wallet never stalls every market. */
async function chooseSeller(buyer, mint) {
  if ((await freeCollateral(seller.publicKey, mint)) >= 60) return seller;
  return pick(makers.filter((k) => !k.publicKey.equals(buyer.publicKey)));
}

async function binaryTrade(t) {
  const buyer = pick(makers);
  const from = await chooseSeller(buyer, t.market.collateralMint);
  const outcome = Math.random() < 0.5 ? "yes" : "no";
  t.prices[0] = walk(t.prices[0], t.anchors[0]);
  const p =
    outcome === "yes" ? t.prices[0] : Math.round((1 - t.prices[0]) * 100) / 100;
  const qty = new BN(5 + Math.floor(Math.random() * 36));
  // 1. Seller sells contracts it already holds and splits complete sets only
  // for the shortfall (each set costs one collateral token).
  const held = await P.account.predictionPosition.fetchNullable(
    pr.derivePredictionPositionPda(t.key, from.publicKey),
  );
  const have = held
    ? outcome === "yes"
      ? held.yesFree
      : held.noFree
    : new BN(0);
  const shortfall = qty.sub(BN.min(qty, have));
  if (shortfall.gtn(0))
    await send(
      [
        await programFor(from)
          .methods.sharedCompleteSet(shortfall, true)
          .accountsPartial({
            owner: from.publicKey,
            market: t.key,
            position: pr.derivePredictionPositionPda(t.key, from.publicKey),
            mint: t.market.collateralMint,
            assetBalance: sh.assetBalancePda(
              from.publicKey,
              t.market.collateralMint,
            ),
            assetAuthority: sh.assetAuthorityPda(t.market.collateralMint),
            assetVault: sh.assetVaultPda(t.market.collateralMint),
            marketAuthority: o.deriveVaultAuthorityPda(t.key),
            marketVault: t.market.collateralVault,
            tokenProgram: o.TOKEN_PROGRAM_ID,
          })
          .instruction(),
      ],
      [from],
    );
  // 2. Maker bids; 3. seller sells into it. Complements on so a crossing bid
  // fills through the other outcome instead of being rejected at rest.
  for (const [kp, side] of [
    [buyer, "bid"],
    [from, "ask"],
  ]) {
    if (side === "ask") await sleep(15 + Math.random() ** 2 * 200);
    const snap = await sh.readSharedBook(P, t.key);
    const plan = await sh.buildSharedTrade(
      programFor(kp),
      snap,
      kp.publicKey,
      outcome,
      side,
      price(p),
      qty,
      [],
      true,
    );
    if (plan.instructions.length) await send(plan.instructions, [kp]);
  }
  return `${outcome.toUpperCase()} ${p.toFixed(2)} x${qty}`;
}

async function multiTrade(t) {
  const buyer = pick(makers);
  const from = await chooseSeller(buyer, t.mk.collateralMint);
  const i = Math.floor(Math.random() * t.n);
  t.prices[i] = walk(t.prices[i], t.anchors[i]);
  const p = Math.min(0.95, t.prices[i]);
  const lot = t.mk.terms.quantityLot.toNumber();
  const qty = new BN(
    lot * (1 + Math.floor(Math.random() * Math.max(1, Math.floor(40 / lot)))),
  );
  const held = await m
    .multiAccounts(P)
    .multiOutcomePosition.fetchNullable(
      m.multiPositionPda(t.key, from.publicKey),
    );
  const have = held ? held.free[i] : new BN(0);
  // Split whole lots for the shortfall only.
  const missing = qty.sub(BN.min(qty, have));
  const shortfall = missing
    .addn(lot - 1)
    .divn(lot)
    .muln(lot);
  if (shortfall.gtn(0))
    await send(
      [
        await programFor(from)
          .methods.multiOutcomeCompleteSet(shortfall, true)
          .accountsStrict(m.custody(t.key, from.publicKey, t.mk.collateralMint))
          .instruction(),
      ],
      [from],
    );
  for (const [kp, side] of [
    [buyer, "bid"],
    [from, "ask"],
  ]) {
    if (side === "ask") await sleep(15 + Math.random() ** 2 * 200);
    const mk = await m.multiAccounts(P).multiOutcomeMarket.fetch(t.key);
    const b = await m.readMultiBook(P, t.key);
    const plan = await m.buildMultiTrade(
      programFor(kp),
      t.key,
      mk,
      b.book,
      b.rows,
      kp.publicKey,
      i,
      side,
      price(p),
      qty,
      feeBps,
      true,
      [],
      null,
    );
    if (plan.transaction.instructions.length)
      await send(plan.transaction, [kp]);
  }
  return `${t.mk.terms.outcomeLabels[i]} ${p.toFixed(2)} x${qty}`;
}

let last = "",
  ok = 0,
  failed = 0,
  streak = 0;
while (Date.now() < deadline) {
  let t;
  try {
    await loadMarkets();
    if (!markets.length) throw new Error("no open market");
    // Markets closing sooner trade more often; never the same one twice in a row.
    const rest = markets
      .filter((x) => x.slug !== last)
      .sort((a, b) => a.closes - b.closes);
    t = rest[Math.floor(Math.random() ** 1.4 * rest.length)] ?? markets[0];
    last = t.slug;
    const what =
      t.kind === "binary" ? await binaryTrade(t) : await multiTrade(t);
    ok++;
    streak = 0;
    console.log(`${new Date().toISOString()} ok   ${t.slug}: ${what}`);
  } catch (cause) {
    failed++;
    console.log(
      `${new Date().toISOString()} fail ${t?.slug}: ${String(
        cause?.message ?? cause,
      )
        .split("\n")[0]
        .slice(0, 160)}`,
    );
    // Back off instead of hammering a failing path.
    if (++streak >= 10) {
      console.log(
        `${new Date().toISOString()} 10 failures in a row; pausing 60s`,
      );
      await new Promise((r) => setTimeout(r, 60_000));
      streak = 0;
    }
  }
  await sleep(Math.min(gap(), Math.max(0, (deadline - Date.now()) / 1000)));
}
console.log(`done: ${ok} trades, ${failed} failures`);
process.exit(0);
