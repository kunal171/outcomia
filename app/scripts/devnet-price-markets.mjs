#!/usr/bin/env node
/** Short-term CoinGecko price markets on devnet, settled within the hour.
 *
 *   node scripts/devnet-price-markets.mjs create [--send]
 *   node scripts/devnet-price-markets.mjs settle [--send] [--loop]
 *
 * create: builds the slate with strikes near live CoinGecko prices, uploads
 *   each rules document to Arweave (Turbo), creates and opens the market with
 *   a shared book, gives it the 30-minute dispute window and rests a few bids.
 * settle: for each market in the report, sets the window if it is missing;
 *   15 minutes after the observation reads the point the rules name, uploads
 *   the evidence and proposes YES, NO or Invalid; once the window has passed,
 *   finalizes. With --loop it repeats every 5 minutes.
 *
 * Without --send nothing is sent. The CLI wallet (~/.config/solana/id.json)
 * is creator and resolver and must be an active admin. Bids come from the
 * demo-markets maker wallets (DEMO_WALLETS). COINGECKO_API_KEY comes from the
 * environment or ENV_FILE. Report: target/devnet/price-markets-result.json.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTypeScript } from "./support/typescript.mjs";

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");
const bs58 = require("bs58").default ?? require("bs58");

const root = fileURLToPath(new URL("../../", import.meta.url));
const lib = (p) => loadTypeScript(new URL(`../lib/${p}`, import.meta.url));
const o = lib("outcomia.ts");
const pr = lib("prediction.ts");
const sh = lib("shared.ts");
const disputes = lib("disputes.ts");
const draftLib = lib("prediction-rules-draft.ts");
const ref = lib("coingecko/price-reference.ts");
const builder = lib("coingecko/builder.ts");
const history = lib("coingecko/history.ts");
const server = lib("coingecko/server.ts");
const feeSweep = lib("fee-sweep.ts");

const [mode, ...flags] = process.argv.slice(2);
assert.ok(["create", "settle"].includes(mode), "create or settle");
const send = flags.includes("--send");
const loop = flags.includes("--loop");

// ---- Settings ---------------------------------------------------------------
const UNIT = 1_000_000; // tUSDC has 6 decimals; one contract pays 1 tUSDC
const TICK = 10_000; // 0.01 tUSDC
const TUSDC = new PublicKey("FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd");
const FALLBACK = "3V3LA5R2YW8oVtfMEnQsDCTgQTUkz4N3JDFKEsoFFx9d";
const HOUR = 3600;
const DAY = 86_400;
/** Daily markets at the next 00:00 UTC, two more at 12:00 UTC after it. */
const nextMidnight = (Math.floor(Date.now() / 1000 / DAY) + 1) * DAY;
const SLATE = [
  { coinId: "solana", symbol: "SOL", name: "Solana", comparator: "above", at: nextMidnight, shift: 0 },
  { coinId: "bitcoin", symbol: "BTC", name: "Bitcoin", comparator: "above", at: nextMidnight, shift: 0 },
  { coinId: "ethereum", symbol: "ETH", name: "Ethereum", comparator: "above", at: nextMidnight, shift: 0 },
  { coinId: "bonk", symbol: "BONK", name: "Bonk", comparator: "above", at: nextMidnight, shift: 0 },
  { coinId: "jupiter-exchange-solana", symbol: "JUP", name: "Jupiter", comparator: "above", at: nextMidnight, shift: 0 },
  { coinId: "solana", symbol: "SOL", name: "Solana", comparator: "below", at: nextMidnight + 12 * HOUR, shift: -0.03 },
  { coinId: "bitcoin", symbol: "BTC", name: "Bitcoin", comparator: "above", at: nextMidnight + 12 * HOUR, shift: 0.02 },
];
/** Wait this long after the observation before proposing Invalid for a
 * missing point, in case CoinGecko is late. */
const MISSING_GRACE = 45 * 60;

// ---- Environment --------------------------------------------------------------
const envFile = process.env.ENV_FILE ?? path.join(root, "app/.env");
const fileEnv = {};
if (fs.existsSync(envFile))
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (match) fileEnv[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
const env = { ...fileEnv, ...process.env };
const rpc = (() => {
  if (env.SOLANA_RPC_URL) return env.SOLANA_RPC_URL;
  if (!env.HELIUS_RPC_URL) return "https://api.devnet.solana.com";
  const url = new URL(env.HELIUS_RPC_URL);
  if (env.HELIUS_API_KEY && !url.searchParams.has("api-key"))
    url.searchParams.set("api-key", env.HELIUS_API_KEY);
  return url.toString();
})();
const cg = server.createCoinGecko(env);
const conn = new Connection(rpc, "confirmed");
const keyFrom = (file, index) => {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(index === undefined ? raw : raw[index]));
};
const admin = keyFrom(path.join(os.homedir(), ".config/solana/id.json"));
const idl = JSON.parse(fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"));
const programFor = (kp) =>
  new Program(idl, new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }));
const P = programFor(admin);

const reportFile = path.join(root, "target/devnet/price-markets-result.json");
const report = fs.existsSync(reportFile)
  ? JSON.parse(fs.readFileSync(reportFile, "utf8"))
  : { program: idl.address, markets: {} };
const save = () => {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function sendTx(label, instructions, signers = [admin]) {
  const tx = new Transaction().add(...instructions);
  if (!send) {
    tx.feePayer = signers[0].publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const r = await conn.simulateTransaction(tx, signers);
    const err = r.value.err
      ? `${JSON.stringify(r.value.err)} ${(r.value.logs ?? []).filter((l) => /Error|failed/.test(l)).slice(-1)}`
      : "ok";
    log(`simulate ${label}: ${err}`);
    return r.value.err ? null : "simulated";
  }
  const signature = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
  log(`ok ${label} ${signature}`);
  return signature;
}

// ---- Arweave ------------------------------------------------------------------
let turbo;
async function upload(bytes, documentType) {
  if (!send) return { uri: `ar://${"x".repeat(43)}`, id: null };
  if (!turbo) {
    const { TurboFactory } = await import(require.resolve("@ardrive/turbo-sdk"));
    turbo = TurboFactory.authenticated({ privateKey: bs58.encode(admin.secretKey), token: "solana" });
  }
  const receipt = await turbo.upload({
    data: bytes,
    dataItemOpts: {
      tags: [
        { name: "Content-Type", value: "application/json" },
        { name: "App-Name", value: "Outcomia" },
        { name: "Document-Type", value: documentType },
        { name: "Schema-Version", value: "1" },
      ],
    },
  });
  assert.match(receipt.id, /^[A-Za-z0-9_-]{43}$/);
  // Read it back until the gateway serves the exact bytes.
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`https://turbo-gateway.com/raw/${receipt.id}`).catch(() => null);
    if (r?.ok && Buffer.from(await r.arrayBuffer()).equals(bytes)) return { uri: `ar://${receipt.id}`, id: receipt.id };
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
  throw new Error(`${documentType} ${receipt.id} was not served back in time`);
}

// ---- Accounts -------------------------------------------------------------------
const manage = (market) => ({
  authority: admin.publicKey,
  market,
  adminRecord: o.deriveAdminRecordPda(admin.publicKey),
});
const windowIx = (market) =>
  P.methods
    .setMarketDisputeWindow(new BN(ref.PRICE_MARKET_DISPUTE_WINDOW_SECONDS))
    .accountsStrict({
      admin: admin.publicKey,
      adminRecord: o.deriveAdminRecordPda(admin.publicKey),
      market,
      disputeConfig: disputes.disputeConfigPda(),
      dispute: disputes.marketDisputePda(market),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
/** Sets the market's short window unless its dispute record already exists. */
async function ensureWindow(rec, market) {
  if (rec.window) return;
  const existing = await conn.getAccountInfo(disputes.marketDisputePda(market));
  if (existing) {
    const record = await P.account.marketDispute.fetch(disputes.marketDisputePda(market));
    rec.window = Number(record.windowSeconds);
    return save();
  }
  try {
    if (await sendTx(`${rec.slug}: 30-minute dispute window`, [await windowIx(market)]))
      if (send) rec.window = ref.PRICE_MARKET_DISPUTE_WINDOW_SECONDS;
    save();
  } catch (cause) {
    log(`window not set for ${rec.slug} (program upgrade pending?): ${String(cause.message).split("\n")[0]}`);
  }
}

// ---- create ---------------------------------------------------------------------
async function create() {
  const wallets = JSON.parse(
    fs.readFileSync(env.DEMO_WALLETS ?? path.join(root, "target/deploy-history/2026-11-23-demo-markets/wallets.json"), "utf8"),
  ).map((s) => Keypair.fromSecretKey(Uint8Array.from(s)));
  const [m1, m2, m3, m4, taker] = wallets;
  const now = Math.floor(Date.now() / 1000);

  for (const item of SLATE) {
    const asset = { kind: "coin", coinId: item.coinId, symbol: item.symbol, name: item.name };
    const quote = await cg.quote(asset);
    const strike = builder.defaultStrike(String(Number(quote.priceUsd) * (1 + item.shift)));
    const built = builder.buildPriceReference(asset, item.comparator, strike, item.at, now);
    assert.ok(built.ok, built.error);
    const reference = built.reference;
    const slug = `${item.symbol.toLowerCase()}-${item.comparator}-${strike}-${new Date(item.at * 1000).toISOString().slice(0, 13)}`;
    const rec = (report.markets[slug] ??= { slug, reference, id: crypto.randomBytes(32).toString("hex") });
    const market = pr.derivePredictionMarketPda(Buffer.from(rec.id, "hex"));
    rec.address = market.toBase58();
    save();

    // Fair YES price from how often the move happened before.
    const series = await cg.history(asset);
    const rate = history.baseRate(series, Number(quote.priceUsd), Number(strike), item.comparator, history.daysLeft(now, item.at));
    const p = Math.min(0.92, Math.max(0.08, rate ? rate.rate : 0.5));
    rec.fairYes = Number(p.toFixed(2));
    log(`${slug}: ${item.symbol} $${quote.priceUsd}, strike ${strike}, fair YES ${rec.fairYes}`);

    if (!(await conn.getAccountInfo(market))) {
      const draft = {
        ...draftLib.initialPredictionRulesDraft(),
        fallbackEnabled: true,
        fallbackResolver: FALLBACK,
      };
      const terms = builder.applyPriceTerms(draft, reference);
      const content = draftLib.serializePredictionRulesDraft(terms.draft, admin.publicKey.toBase58());
      assert.equal(builder.priceTermsIssue(content), null);
      const bytes = Buffer.from(content);
      const parsed = await pr.parsePredictionRules(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
      const rules = rec.rulesUri ? { uri: rec.rulesUri } : await upload(bytes, "Prediction-Market-Rules");
      if (send) rec.rulesUri = rules.uri;
      rec.name = terms.name;
      save();
      const signature = await sendTx(`${slug}: create`, [
        await P.methods
          .initializePredictionMarket(
            [...Buffer.from(rec.id, "hex")],
            {
              resolver: parsed.resolver,
              fallback: parsed.fallback,
              closeTs: parsed.closeTs,
              earliestResolutionTs: parsed.earliestResolutionTs,
              resolutionDelaySeconds: parsed.resolutionDelaySeconds,
              payoutPerContract: new BN(UNIT),
              priceTick: new BN(TICK),
              rulesUri: rules.uri,
              questionHash: parsed.questionHash,
              rulesHash: parsed.rulesHash,
            },
            terms.name,
            "outcomia-tUSDC",
          )
          .accountsPartial({
            authority: admin.publicKey,
            adminRecord: o.deriveAdminRecordPda(admin.publicKey),
            market,
            collateralMint: TUSDC,
            vaultAuthority: o.deriveVaultAuthorityPda(market),
            collateralVault: o.deriveVaultPda(market, TUSDC),
            marketMetadata: o.deriveMarketMetadataPda(market),
            marketFees: o.deriveMarketFeesPda(market),
            orderBook: pr.derivePredictionBookPda(market),
            tokenProgram: o.TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
        await P.methods.openPredictionMarket().accountsStrict(manage(market)).instruction(),
        await P.methods
          .initializeSharedBook({ prediction: {} })
          .accountsStrict({ ...manage(market), book: sh.sharedBookPda(market), systemProgram: SystemProgram.programId })
          .instruction(),
      ]);
      if (!signature || !send) continue;
    }
    await ensureWindow(rec, market);

    // Resting bids around the fair price, and one small trade for a last price.
    if (!send || rec.seeded) continue;
    for (const kp of [m1, m2, m3, m4, taker]) {
      const position = pr.derivePredictionPositionPda(market, kp.publicKey);
      if (await conn.getAccountInfo(position)) continue;
      await sendTx(`${slug}: position`, [
        await P.methods
          .initializePredictionPosition()
          .accountsStrict({ owner: kp.publicKey, market, position, systemProgram: SystemProgram.programId })
          .instruction(),
      ], [kp]);
    }
    const price = (x) => new BN(Math.round(x * 100) * TICK);
    const trade = async (kp, outcome, px, qty, complement) => {
      const snap = await sh.readSharedBook(P, market);
      const plan = await sh.buildSharedTrade(programFor(kp), snap, kp.publicKey, outcome, "bid", price(px), new BN(qty), [], complement);
      assert.ok(plan.remaining.isZero(), plan.stopReason);
      await sendTx(`${slug}: bid ${outcome} ${px.toFixed(2)} x${qty}`, plan.instructions, [kp]);
    };
    const yes = rec.fairYes;
    const no = 1 - yes;
    for (const [kp, outcome, px, qty] of [
      [m1, "yes", yes - 0.02, 150],
      [m2, "yes", yes - 0.05, 300],
      [m3, "no", no - 0.02, 150],
      [m4, "no", no - 0.05, 300],
    ])
      if (px >= 0.01) await trade(kp, outcome, px, qty, false);
    await trade(taker, "yes", Math.min(0.99, yes + 0.02), 20, true);
    rec.seeded = true;
    save();
  }
}

// ---- settle ---------------------------------------------------------------------
async function settleOnce() {
  const now = Math.floor(Date.now() / 1000);
  for (const rec of Object.values(report.markets)) {
    if (rec.final) continue;
    const market = new PublicKey(rec.address);
    const m = await P.account.predictionMarket.fetchNullable(market);
    if (!m) continue;
    if (m.finalOutcome) {
      rec.final = Object.keys(m.finalOutcome)[0];
      log(`${rec.slug}: final ${rec.final}`);
      save();
      continue;
    }
    const reference = ref.parsePriceReference(rec.reference);
    const at = reference.observationTimestamp;
    if (!m.proposal) {
      await ensureWindow(rec, market);
      if (now < at + ref.SETTLEMENT_DELAY_SECONDS) continue;
      const settlement = await cg.settlement(reference.asset, at);
      if (settlement.status === "pending") continue;
      if (settlement.status === "missing" && now < at + MISSING_GRACE) continue;
      const outcome =
        settlement.status === "settled"
          ? ref.outcomeFor(reference, settlement.point.priceUsd).toLowerCase()
          : "invalid";
      const evidence = Buffer.from(
        JSON.stringify(
          {
            market: rec.address,
            kind: "binary",
            outcome,
            rules: rec.rulesUri,
            request: `https://api.coingecko.com/api/v3${ref.settlementRequest(reference)}`,
            point: settlement.status === "settled" ? settlement.point : null,
            strikeUsd: reference.strikeUsd,
            comparator: reference.comparator,
            retrievedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
      );
      const { uri } = await upload(evidence, "Prediction-Market-Evidence");
      const hash = [...crypto.createHash("sha256").update(evidence).digest()];
      const signature = await sendTx(`${rec.slug}: propose ${outcome}`, [
        await P.methods
          .proposePrediction({ [outcome]: {} }, uri, hash, false)
          .accountsPartial({
            resolver: admin.publicKey,
            market,
            adminRecord: o.deriveAdminRecordPda(admin.publicKey),
            disputeConfig: disputes.disputeConfigPda(),
            dispute: disputes.marketDisputePda(market),
          })
          .instruction(),
      ]);
      if (signature && send) {
        rec.proposed = { outcome, evidence: uri, price: settlement.point?.priceUsd ?? null };
        save();
      }
      continue;
    }
    // Finalize once both the review delay and the window are over.
    const record = await P.account.marketDispute.fetchNullable(disputes.marketDisputePda(market));
    const proposedAt = m.proposal.proposedAt.toNumber();
    const end = proposedAt + Math.max(m.resolutionDelaySeconds.toNumber(), record ? Number(record.windowSeconds) : 0);
    if (now < end || (record && "open" in record.state)) continue;
    // Finalizing also sweeps the market's earned fees to the treasury.
    const book = await P.account.sharedBook.fetchNullable(sh.sharedBookPda(market));
    const sweep =
      book && !book.accruedQuoteFees.isZero()
        ? await feeSweep.sweepBookInstructions(P, admin.publicKey, sh.sharedBookPda(market), book.quoteMint)
        : [];
    await sendTx(`${rec.slug}: finalize${sweep.length ? " and sweep fees" : ""}`, [
      await P.methods
        .advancePrediction(2)
        .accountsPartial({ market, dispute: disputes.marketDisputePda(market) })
        .instruction(),
      ...sweep,
    ]);
  }
}

// Open RPC and upload clients keep Node alive; leave once the work is done.
if (mode === "create") {
  await create();
  process.exit(0);
} else if (!loop) {
  await settleOnce();
  process.exit(0);
} else
  for (;;) {
    try {
      await settleOnce();
    } catch (cause) {
      log(`settle failed: ${String(cause?.message ?? cause).split("\n")[0]}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5 * 60_000));
  }
