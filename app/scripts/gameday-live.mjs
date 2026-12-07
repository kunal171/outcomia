#!/usr/bin/env node
/** GameDay live on devnet: in-play markets for one real match, run by a bot
 * that follows the match on API-Football.
 *
 *   node scripts/gameday-live.mjs find <YYYY-MM-DD> [league-id]
 *   node scripts/gameday-live.mjs operator [--send]
 *   node scripts/gameday-live.mjs markets <fixture-id> [--send]
 *   node scripts/gameday-live.mjs run <fixture-id> [--send]
 *   node scripts/gameday-live.mjs withdraw <fixture-id> <slug>… [--send]
 *
 * find: lists that day's fixtures (optionally one league) with their ids.
 * operator: creates the bot key (BOT_KEY, default
 *   ~/.config/solana/outcomia-live-bot.json, mode 600) if it is missing, has
 *   the CLI admin add it as a live operator and funds it with 0.5 SOL.
 * markets: opens the next-goal pair for the feed's score now (before
 *   kickoff: who scores first); run does this by itself. Each market's rules
 *   are kept under devnet/rules/live/<fixture>/ and uploaded to Arweave; the
 *   market is created, opened with a shared book, registered as a live
 *   market of the fixture, and two demo makers rest a YES and a NO bid.
 * withdraw: stops trading, sends back resting orders and settles Invalid
 *   (with a note as evidence) markets that have issued no contracts.
 * run: polls the fixture every LIVE_POLL_SECONDS (default 30).
 *   - In regulation time it keeps one pair of next-goal markets open: who
 *     scores first, then after each goal "<team> equalise from 0-1",
 *     "<team> make it 0-2", "<team> take the lead from 1-1"… up to the 6th
 *     goal. A pair whose starting score is taken back settles Invalid.
 *   - A goal pauses every trading market at once, uploads the API response
 *     as evidence and settles the markets that goal decides.
 *   - A red card, a VAR review or a suspension pauses trading too.
 *   - LIVE_REOPEN_SECONDS (default 60) after the last such event, the bot
 *     sends back the open orders of the markets it paused and reopens them,
 *     and opens the pair for the new score.
 *   - At the end of regulation time, what is left settles NO; an abandoned
 *     match settles Invalid.
 *   - A goal taken back after it settled a market corrects that market to
 *     Invalid while the correction window is open (see the rules).
 *   - Once a result's payout time passes it finalizes the market and sweeps
 *     its fees; it stops when every market is final.
 *
 * Without --send nothing is sent (transactions are simulated, uploads are
 * dry runs). LIVE_FIXTURE_FILE replaces the feed with a saved fixtures
 * response, for a rehearsal on devnet. API_FOOTBALL_KEY comes from the environment or ENV_FILE
 * (app/.env); API_FOOTBALL_HOST picks RapidAPI when it names it.
 * LIVE_FEED=espn follows the match on ESPN's public scoreboard instead, with
 * no key, for devnet demos: fixture ids are then ESPN match ids. The CLI
 * wallet (~/.config/solana/id.json) creates the markets and must be an
 * active admin. Report: target/devnet/live-<fixture>.json.
 * SOLANA_RPC_URL is the RPC endpoint (public devnet by default). A backup
 * endpoint takes over when it rate-limits or fails and carries the websocket
 * subscriptions: Helius devnet with HELIUS_BACKUP_API_KEY, or any endpoint
 * named by SOLANA_RPC_BACKUP_URL (which wins when both are set).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTypeScript } from "./support/typescript.mjs";
import { arweaveUploader } from "./support/arweave.mjs";
import {
  ABANDONED,
  AFTER_REGULATION,
  STOPPED,
  desiredOutcome,
  evidenceView,
  fromEspn,
  nextGoal,
  reconcileGoals,
  reopenable,
  regulationScore,
} from "./support/live-feed.mjs";

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");

const root = fileURLToPath(new URL("../../", import.meta.url));
const lib = (p) => loadTypeScript(new URL(`../lib/${p}`, import.meta.url));
const o = lib("outcomia.ts");
const pr = lib("prediction.ts");
const sh = lib("shared.ts");
const disputes = lib("disputes.ts");
const live = lib("gameday-live.ts");
const feeSweep = lib("fee-sweep.ts");

const [mode, arg, ...rest] = process.argv.slice(2);
const flags = [arg, ...rest].filter((a) => a?.startsWith("--"));
const send = flags.includes("--send");

const UNIT = 1_000_000; // tUSDC has 6 decimals; one contract pays 1 tUSDC
const TICK = 10_000; // 0.01 tUSDC
const TUSDC = new PublicKey("FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd");
const FALLBACK = "3V3LA5R2YW8oVtfMEnQsDCTgQTUkz4N3JDFKEsoFFx9d";
const DAY = 86_400;
/** Live markets close 2h15m after kickoff: 90 minutes, half time, stoppage. */
const CLOSE_AFTER_KICKOFF = 135 * 60;
/** Review delay of a live market: its result pays out 15 minutes later. */
const DELAY = 15 * 60;

const envFile = process.env.ENV_FILE ?? path.join(root, "app/.env");
const fileEnv = {};
if (fs.existsSync(envFile))
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) fileEnv[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
const env = { ...fileEnv, ...process.env };
const rpc =
  env.SOLANA_RPC_URL ??
  env.HELIUS_RPC_URL ??
  env.NEXT_PUBLIC_SOLANA_RPC_URL ??
  "https://api.devnet.solana.com";
/** A second RPC endpoint, used when the first one rate-limits, fails or is
 * unreachable, and for websocket subscriptions, which the public endpoint
 * often refuses during a match: SOLANA_RPC_BACKUP_URL, else Helius devnet
 * with HELIUS_BACKUP_API_KEY. */
function backupUrl() {
  if (env.SOLANA_RPC_BACKUP_URL) return env.SOLANA_RPC_BACKUP_URL;
  const key = env.HELIUS_BACKUP_API_KEY?.trim();
  if (!key) return undefined;
  const url = new URL("https://devnet.helius-rpc.com/");
  url.searchParams.set("api-key", key);
  return url.toString();
}
const backup = backupUrl();
const conn = new Connection(rpc, {
  commitment: "confirmed",
  ...(backup && {
    disableRetryOnRateLimit: true,
    wsEndpoint: backup.replace(/^http/, "ws"),
    fetch: async (url, init) => {
      try {
        const r = await fetch(url, init);
        if (r.status !== 429 && r.status < 500) return r;
      } catch {
        // Unreachable: try the backup.
      }
      return fetch(backup, init);
    },
  }),
});
const keyFrom = (file) =>
  Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))),
  );
const admin = keyFrom(path.join(os.homedir(), ".config/solana/id.json"));
const botFile =
  env.BOT_KEY ??
  path.join(os.homedir(), ".config/solana/outcomia-live-bot.json");
const idl = JSON.parse(
  fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const programFor = (kp) =>
  new Program(
    idl,
    new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }),
  );
const P = programFor(admin);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

/** Sends (or simulates) instructions in as few transactions as fit. */
async function sendTx(label, instructions, signers) {
  if (!instructions.length) return true;
  const txs = live.packTransactions(instructions, signers[0].publicKey);
  for (const [i, tx] of txs.entries()) {
    const part = txs.length > 1 ? ` (${i + 1}/${txs.length})` : "";
    if (!send) {
      tx.feePayer = signers[0].publicKey;
      tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
      const r = await conn.simulateTransaction(tx, signers);
      const err = r.value.err
        ? `${JSON.stringify(r.value.err)} ${(r.value.logs ?? []).filter((l) => /Error|failed/.test(l)).slice(-1)}`
        : "ok";
      log(`simulate ${label}${part}: ${err}`);
      if (r.value.err) return false;
      continue;
    }
    const signature = await sendAndConfirmTransaction(
      conn,
      new Transaction().add(...tx.instructions),
      signers,
      { commitment: "confirmed" },
    );
    log(`ok ${label}${part} ${signature}`);
  }
  return true;
}

// ---- API-Football ---------------------------------------------------------------
const host = env.API_FOOTBALL_HOST ?? "v3.football.api-sports.io";
async function football(pathAndQuery) {
  const key = env.API_FOOTBALL_KEY;
  if (!key)
    throw new Error("Set API_FOOTBALL_KEY in the environment or in app/.env");
  const headers = host.includes("rapidapi")
    ? { "x-rapidapi-key": key, "x-rapidapi-host": host }
    : { "x-apisports-key": key };
  const r = await fetch(`https://${host}/${pathAndQuery}`, { headers });
  const text = await r.text();
  const body = JSON.parse(text);
  const errors =
    body.errors && Object.keys(body.errors).length ? body.errors : null;
  if (!r.ok || errors)
    throw new Error(
      `API-Football ${r.status}: ${JSON.stringify(errors ?? body).slice(0, 200)}`,
    );
  return {
    body,
    bytes: Buffer.from(text),
    remaining: r.headers.get("x-ratelimit-requests-remaining"),
  };
}
// ---- ESPN (keyless, devnet demos) -----------------------------------------------
const espn = env.LIVE_FEED === "espn";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";
async function espnGet(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`ESPN ${r.status}: ${url}`);
  return r.json();
}
const FEED = espn
  ? {
      name: "ESPN",
      source: (id) => `${ESPN}/all/summary?event=${id}`,
      async fixture(id) {
        const body = fromEspn(await espnGet(this.source(id)));
        return {
          body,
          bytes: Buffer.from(JSON.stringify(body)),
          remaining: "no limit",
        };
      },
    }
  : {
      name: "API-Football",
      source: (id) => `https://${host}/fixtures?id=${id}`,
      fixture: (id) => football(`fixtures?id=${id}`),
    };

/** LIVE_FIXTURE_FILE stands in for the feed in a rehearsal: an API-Football
 * fixtures response saved to a file, edited by hand to play a match. */
const fixtureOf = async (id) => {
  const file = env.LIVE_FIXTURE_FILE;
  const r = file
    ? (() => {
        const bytes = fs.readFileSync(file);
        return { body: JSON.parse(bytes), bytes, remaining: "rehearsal" };
      })()
    : await FEED.fixture(id);
  const fx = r.body.response?.[0];
  if (!fx) throw new Error(`${FEED.name} has no fixture ${id}`);
  return { ...r, fx };
};

// ---- Report -----------------------------------------------------------------------
const reportFile = (id) => path.join(root, `target/devnet/live-${id}.json`);
function loadReport(id) {
  const file = reportFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}
function saveReport(rec) {
  const file = reportFile(rec.fixtureId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
}

// ---- find ---------------------------------------------------------------------------
async function find(date, league) {
  assert.match(
    date ?? "",
    /^\d{4}-\d{2}-\d{2}$/,
    "usage: find <YYYY-MM-DD> [league-id]",
  );
  if (espn) {
    // ESPN leagues are slugs: eng.1, esp.1, ita.1, ger.1, uefa.champions…
    const body = await espnGet(
      `${ESPN}/${league ?? "all"}/scoreboard?dates=${date.replaceAll("-", "")}`,
    );
    for (const e of body.events ?? []) {
      const c = e.competitions[0];
      const side = (s) =>
        c.competitors.find((x) => x.homeAway === s).team.displayName;
      console.log(
        `${e.id}\t${e.date.slice(11, 16)} UTC\t${e.season?.slug ?? ""}\t${side("home")} v ${side("away")}\t${c.status.type.name}`,
      );
    }
    return log(`${body.events?.length ?? 0} matches (ESPN)`);
  }
  const season =
    Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 7 ? 1 : 0);
  const q = league
    ? `fixtures?date=${date}&league=${league}&season=${season}`
    : `fixtures?date=${date}`;
  const { body, remaining } = await football(q);
  for (const f of body.response)
    console.log(
      `${f.fixture.id}\t${f.fixture.date.slice(11, 16)} UTC\t${f.league.name} (${f.league.id})\t${f.teams.home.name} v ${f.teams.away.name}\t${f.fixture.status.short}`,
    );
  log(
    `${body.response.length} fixtures; API requests left today: ${remaining ?? "?"}`,
  );
}

// ---- operator -----------------------------------------------------------------------
async function operator() {
  if (!fs.existsSync(botFile)) {
    if (!send) return log(`would create the bot key at ${botFile}`);
    fs.mkdirSync(path.dirname(botFile), { recursive: true });
    fs.writeFileSync(
      botFile,
      JSON.stringify([...Keypair.generate().secretKey]),
      {
        mode: 0o600,
      },
    );
    log(`created the bot key at ${botFile}`);
  }
  const bot = keyFrom(botFile);
  log(`bot ${bot.publicKey.toBase58()}`);
  if (!(await live.isLiveOperator(P, bot.publicKey)))
    await sendTx(
      "add live operator",
      [await live.addLiveOperator(P, admin.publicKey, bot.publicKey)],
      [admin],
    );
  const balance = await conn.getBalance(bot.publicKey);
  if (balance < 0.2 * LAMPORTS_PER_SOL)
    await sendTx(
      "fund the bot with 0.5 SOL",
      [
        SystemProgram.transfer({
          fromPubkey: admin.publicKey,
          toPubkey: bot.publicKey,
          lamports: 0.5 * LAMPORTS_PER_SOL,
        }),
      ],
      [admin],
    );
}

// ---- markets --------------------------------------------------------------------------
function rulesDocument(spec, fx, kickoff, competition) {
  const close = kickoff + CLOSE_AFTER_KICKOFF;
  return {
    schemaVersion: 1,
    question: spec.question,
    description: `${fx.teams.home.name} v ${fx.teams.away.name}, ${competition}, kickoff ${new Date(kickoff * 1000).toISOString().replace(".000Z", "Z")}. A GameDay live market: trading pauses when a goal, a red card or a VAR review is reported, orders resting at that moment go back to their owners before trading reopens, and the market settles as soon as its result is known.`,
    resolutionSource: `${FEED.name} match ${fx.fixture.id} (score and events), checked against the competition's official match report.`,
    resolutionRules: {
      yesCriteria: spec.yes,
      noCriteria: spec.no,
      invalidCriteria:
        "Resolve Invalid if the match is abandoned or not completed on its scheduled day, if the score this market starts from is taken back (a goal before it is overturned), or if a goal that decided this market is overturned after trading stopped and the market can no longer be settled on the corrected score.",
      evidenceRequirements: `Provide the ${FEED.name} data for the match at the time of the decision (score and events) and the observation time in UTC.`,
      conflictingEvidencePolicy:
        "The official match report prevails over the data feed. A result proposed from the feed may be corrected during the review delay.",
    },
    closeTimestamp: close,
    earliestResolutionTimestamp: close,
    primaryResolver: admin.publicKey.toBase58(),
    fallback: {
      resolver: FALLBACK,
      availableTimestamp: close + DAY,
      proposalDeadlineTimestamp: close + 8 * DAY,
      activation: "No primary proposal exists at the activation time",
      procedure:
        "The fallback resolver applies the same criteria and evidence requirements.",
      noProposalOutcome: "Invalid after the proposal deadline",
    },
    resolutionDelaySeconds: DELAY,
  };
}

const makers = () =>
  JSON.parse(
    fs.readFileSync(
      env.DEMO_WALLETS ??
        path.join(
          root,
          "target/deploy-history/2026-11-23-demo-markets/wallets.json",
        ),
      "utf8",
    ),
  )
    .slice(0, 2)
    .map((s) => Keypair.fromSecretKey(Uint8Array.from(s)));

function newReport(id, fx) {
  return {
    fixtureId: id,
    home: fx.teams.home.name,
    away: fx.teams.away.name,
    competition: fx.league.name,
    kickoff: Math.floor(Date.parse(fx.fixture.date) / 1000),
    markets: {},
  };
}

/** Creates, opens and registers one live market (signed by the CLI admin,
 * its resolver), then rests a YES and a NO bid from two demo makers. */
async function createMarket(rec, spec, fx) {
  const id = rec.fixtureId;
  const m = (rec.markets[spec.slug] ??= {
    ...spec,
    id: crypto.randomBytes(32).toString("hex"),
  });
  const market = pr.derivePredictionMarketPda(Buffer.from(m.id, "hex"));
  m.address = market.toBase58();
  saveReport(rec);
  if (!(await conn.getAccountInfo(market))) {
    const uploader = arweaveUploader(admin, {
      cacheFile: path.join(root, "target/devnet/arweave-uploads.json"),
      dryRun: !send,
    });
    const rulesDir = path.join(root, `devnet/rules/live/${id}`);
    fs.mkdirSync(rulesDir, { recursive: true });
    const doc = rulesDocument(spec, fx, rec.kickoff, rec.competition);
    const bytes = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
    fs.writeFileSync(path.join(rulesDir, `${spec.slug}.json`), bytes);
    const parsed = await pr.parsePredictionRules(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    );
    const rules = m.rulesUri
      ? { uri: m.rulesUri }
      : await uploader(bytes, { documentType: "Prediction-Market-Rules" });
    if (send) m.rulesUri = rules.uri;
    saveReport(rec);
    const manage = {
      authority: admin.publicKey,
      market,
      adminRecord: o.deriveAdminRecordPda(admin.publicKey),
    };
    const ok = await sendTx(
      `${spec.slug}: create, open, book, register`,
      [
        await P.methods
          .initializePredictionMarket(
            [...Buffer.from(m.id, "hex")],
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
            spec.name,
            "outcomia-tUSDC",
          )
          .accountsPartial({
            ...manage,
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
        await P.methods
          .openPredictionMarket()
          .accountsStrict(manage)
          .instruction(),
        await P.methods
          .initializeSharedBook({ prediction: {} })
          .accountsStrict({
            ...manage,
            book: sh.sharedBookPda(market),
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
        await live.registerLive(P, admin.publicKey, market, id),
      ],
      [admin],
    );
    if (!ok || !send) return;
  }
  if (!send || m.seeded) return;
  const price = (x) => new BN(Math.round(x * 100) * TICK);
  const bid = async (kp, outcome, px, qty) => {
    if (px < 0.01) return;
    const position = pr.derivePredictionPositionPda(market, kp.publicKey);
    if (!(await conn.getAccountInfo(position)))
      await sendTx(
        `${spec.slug}: position`,
        [
          await P.methods
            .initializePredictionPosition()
            .accountsStrict({
              owner: kp.publicKey,
              market,
              position,
              systemProgram: SystemProgram.programId,
            })
            .instruction(),
        ],
        [kp],
      );
    const snap = await sh.readSharedBook(P, market);
    const plan = await sh.buildSharedTrade(
      programFor(kp),
      snap,
      kp.publicKey,
      outcome,
      "bid",
      price(px),
      new BN(qty),
      [],
      false,
    );
    await sendTx(
      `${spec.slug}: bid ${outcome} ${px.toFixed(2)} x${qty}`,
      plan.instructions,
      [kp],
    );
  };
  const [m1, m2] = makers();
  await bid(m1, "yes", spec.p - 0.03, 50);
  await bid(m2, "no", 1 - spec.p - 0.03, 50);
  m.seeded = true;
  saveReport(rec);
}

/** The next-goal pair at the feed's score (before kickoff: who scores
 * first). The bot's run opens these itself; this opens them ahead. */
async function markets(fixtureId) {
  const id = Number(fixtureId);
  assert.ok(Number.isSafeInteger(id) && id > 0, "usage: markets <fixture-id>");
  const { fx } = await fixtureOf(id);
  log(
    `${fx.teams.home.name} v ${fx.teams.away.name}, ${fx.league.name}, kickoff ${fx.fixture.date}, status ${fx.fixture.status.short}`,
  );
  const rec = loadReport(id) ?? newReport(id, fx);
  saveReport(rec);
  for (const spec of nextGoal(
    rec.home,
    rec.away,
    regulationScore(fx),
    fx.fixture.status.elapsed ?? 0,
  ))
    await createMarket(rec, spec, fx);
  log(`report: ${reportFile(id)}`);
}

/** Withdraws live markets before anyone holds a contract: stops trading,
 * sends resting orders back and settles them Invalid with a note as
 * evidence. Refuses a market that has issued contracts. */
async function withdraw(fixtureId, slugs) {
  const id = Number(fixtureId);
  const rec = loadReport(id);
  assert.ok(rec, `no report for fixture ${fixtureId}`);
  assert.ok(slugs.length, "usage: withdraw <fixture-id> <slug>… [--send]");
  const bot = keyFrom(botFile);
  const B = programFor(bot);
  const me = bot.publicKey;
  const targets = slugs.map((s) => {
    const m = rec.markets[s];
    assert.ok(m?.address, `no market ${s} in the report`);
    return m;
  });
  const keys = targets.map((m) => new PublicKey(m.address));
  const accounts = await B.account.predictionMarket.fetchMultiple(keys);
  for (const [i, a] of accounts.entries()) {
    assert.ok(a, `${targets[i].slug} is not on chain`);
    assert.ok(
      a.yesSupply.isZero() && a.noSupply.isZero(),
      `${targets[i].slug} has issued contracts; it cannot be withdrawn`,
    );
    assert.ok(
      !a.proposal && !a.finalOutcome,
      `${targets[i].slug} already has a result`,
    );
  }
  const open = targets.filter((_, i) => "open" in accounts[i].status);
  await sendTx(
    `pause ${open.length}`,
    await Promise.all(
      open.map((m) => live.pauseLive(B, me, false, new PublicKey(m.address))),
    ),
    [bot],
  );
  for (const m of targets) {
    await sleep(2); // public RPC limits on reading books
    const snap = await sh.readSharedBook(B, new PublicKey(m.address));
    const cancels = snap ? await live.cancelAllLive(B, snap, me, false) : [];
    if (cancels.length)
      await sendTx(`${m.slug}: send back ${cancels.length} orders`, cancels, [
        bot,
      ]);
  }
  const evidence = Buffer.from(
    JSON.stringify(
      {
        fixture: id,
        observedAt: new Date().toISOString(),
        note: "Withdrawn with no contracts issued: GameDay live opens the next-goal markets at kickoff and after each goal instead.",
        markets: targets.map((m) => ({ market: m.address, slug: m.slug })),
      },
      null,
      2,
    ),
  );
  const uploader = arweaveUploader(bot, {
    cacheFile: path.join(root, "target/devnet/arweave-uploads.json"),
    dryRun: !send,
  });
  const { uri } = await uploader(evidence, {
    documentType: "Prediction-Market-Evidence",
  });
  const hash = [...crypto.createHash("sha256").update(evidence).digest()];
  const ok = await sendTx(
    `withdraw ${targets.length} (Invalid)`,
    await Promise.all(
      keys.map((k) =>
        live.settleLive(B, me, false, k, "invalid", { uri, hash }),
      ),
    ),
    [bot],
  );
  if (ok && send) {
    for (const m of targets) m.withdrawn = true;
    saveReport(rec);
  }
}

/** Finalizes every proposed market whose payout time has passed (anyone
 * may), sweeping its fees to the treasury. True when all are final. */
async function finalizeDue(B, bot, specs, markets, now) {
  let final = 0;
  for (const [i, spec] of specs.entries()) {
    const m = markets[i];
    if (!m) continue;
    const state = live.liveState(m, now);
    if (state === "paid") {
      final++;
      continue;
    }
    if (state !== "result") continue;
    const address = new PublicKey(spec.address);
    const record = await B.account.marketDispute.fetchNullable(
      disputes.marketDisputePda(address),
    );
    const end = live.payoutAt(
      m.proposal.proposedAt.toNumber(),
      m.resolutionDelaySeconds.toNumber(),
      record ? Number(record.windowSeconds) : 0,
    );
    if (now < end || (record && "open" in record.state)) continue;
    const book = await B.account.sharedBook.fetchNullable(
      sh.sharedBookPda(address),
    );
    const sweep =
      book && !book.accruedQuoteFees.isZero()
        ? await feeSweep.sweepBookInstructions(
            B,
            bot.publicKey,
            sh.sharedBookPda(address),
            book.quoteMint,
          )
        : [];
    if (
      await sendTx(
        `${spec.slug}: finalize`,
        [
          await B.methods
            .advancePrediction(2)
            .accountsPartial({
              market: address,
              dispute: disputes.marketDisputePda(address),
            })
            .instruction(),
          ...sweep,
        ],
        [bot],
      )
    )
      final++;
  }
  return final === specs.length;
}

// ---- run ------------------------------------------------------------------------------
/** Regulation-time statuses in which the next-goal pair is opened. */
const IN_REGULATION = new Set(["1H", "HT", "2H", "LIVE"]);
/** Next-goal pairs are opened up to this goal. */
const MAX_GOAL = 6;

/** A next-goal market's starting score no longer holds (a goal before it
 * was taken back, or went to the other team): it settles Invalid. */
function premiseLost(spec, goals) {
  if (spec.kind !== "goal" || !spec.from) return false;
  const before = goals.slice(0, spec.n - 1);
  const count = (side) => before.filter((g) => g.side === side).length;
  return (
    before.length < spec.n - 1 ||
    count("home") !== spec.from.home ||
    count("away") !== spec.from.away
  );
}

async function run(fixtureId) {
  const id = Number(fixtureId);
  const bot = keyFrom(botFile);
  const B = programFor(bot);
  const me = bot.publicKey;
  assert.ok(
    await live.isLiveOperator(B, me),
    "the bot key is not a live operator; run operator --send",
  );
  let rec = loadReport(id);
  if (!rec) {
    rec = newReport(id, (await fixtureOf(id)).fx);
    saveReport(rec);
  }
  const uploader = arweaveUploader(bot, {
    cacheFile: path.join(root, "target/devnet/arweave-uploads.json"),
    dryRun: !send,
  });
  const state = (rec.bot ??= {
    goals: [],
    alerts: 0,
    pausedByBot: [],
    quietAfter: 0,
  });
  const poll = Number(env.LIVE_POLL_SECONDS ?? 30);
  const reopen = Number(env.LIVE_REOPEN_SECONDS ?? 60);
  log(`running ${rec.home} v ${rec.away}: poll ${poll}s, bot ${me.toBase58()}`);

  for (;;) {
    try {
      if (await pass()) return;
    } catch (e) {
      log(`pass failed: ${String(e.message ?? e).split("\n")[0]}`);
    }
    if (!send) return;
    await sleep(poll);
  }

  /** One poll: true when the bot is done. */
  async function pass() {
    let r;
    try {
      r = await fixtureOf(id);
    } catch (e) {
      log(`feed: ${String(e.message ?? e).split("\n")[0]}`);
      return false;
    }
    const { fx, bytes, remaining } = r;
    const status = fx.fixture.status.short;
    const teamSide = (teamId) =>
      teamId === fx.teams.home.id
        ? "home"
        : teamId === fx.teams.away.id
          ? "away"
          : null;
    const events = (fx.events ?? []).map((e) => ({
      ...e,
      side: teamSide(e.team?.id),
    }));
    const score = regulationScore(fx);
    const goals = reconcileGoals(state.goals, score, events);
    const goalsChanged =
      goals.length !== state.goals.length ||
      goals.some((g, i) => g.side !== state.goals[i]?.side);
    // Red cards and VAR reviews move prices without deciding anything.
    const alerts = events.filter(
      (e) =>
        (e.type === "Card" && /Red/.test(e.detail ?? "")) || e.type === "Var",
    ).length;
    const over = AFTER_REGULATION.has(status);
    const abandoned = ABANDONED.has(status);
    const stopped = STOPPED.has(status);
    const now = Math.floor(Date.now() / 1000);
    if (goalsChanged || alerts !== state.alerts)
      log(
        `${status} ${fx.fixture.status.elapsed ?? "-"}' ${rec.home} ${score.home}-${score.away} ${rec.away}${goalsChanged ? " GOAL CHANGE" : ""}${alerts !== state.alerts ? " ALERT" : ""} (feed requests left ${remaining ?? "?"})`,
      );

    // Every market of the match; withdrawn ones are only finalized.
    const all = Object.values(rec.markets).filter((m) => m.address);
    const addresses = all.map((s) => new PublicKey(s.address));
    const markets = await B.account.predictionMarket.fetchMultiple(addresses);
    const rows = all
      .map((spec, i) => ({
        spec,
        address: addresses[i],
        m: markets[i],
        state: markets[i] ? live.liveState(markets[i], now) : "draft",
      }))
      .filter((r) => !r.spec.withdrawn);

    // 1. Stop trading the moment something happens.
    const trigger =
      goalsChanged || alerts !== state.alerts || stopped || abandoned;
    if (trigger) {
      const trading = rows.filter((r) => r.state === "trading");
      if (
        await sendTx(
          `pause ${trading.length}`,
          await Promise.all(
            trading.map((r) => live.pauseLive(B, me, false, r.address)),
          ),
          [bot],
        )
      ) {
        for (const r of trading) {
          r.state = "paused";
          if (!state.pausedByBot.includes(r.spec.slug))
            state.pausedByBot.push(r.spec.slug);
        }
      }
      state.quietAfter = now + reopen;
    }

    // 2. Settle what is decided; correct a result a taken-back goal changed.
    const decisions = [];
    for (const r of rows) {
      const want = premiseLost(r.spec, goals)
        ? "invalid"
        : desiredOutcome(r.spec, goals, over, abandoned);
      if (["trading", "paused", "closed"].includes(r.state) && want)
        decisions.push({ r, want, correction: false });
      if (r.state === "result") {
        const proposed = Object.keys(r.m.proposal.outcome)[0];
        const target = want ?? "invalid";
        const correctable =
          now <
          r.m.proposal.proposedAt.toNumber() +
            r.m.resolutionDelaySeconds.toNumber();
        if (proposed !== target && correctable)
          decisions.push({ r, want: target, correction: true });
      }
    }
    // A decided market never trades again, even before its result is sent.
    const decided = new Set(decisions.map((d) => d.r.spec.slug));
    if (decisions.length) {
      try {
        await settle(decisions);
      } catch (e) {
        // Most often the evidence upload failed. Stop trading what is
        // decided and settle it on a later pass; the rest of this pass still
        // runs, so results already proposed are finalized on time.
        log(`settle deferred: ${String(e.message ?? e).split("\n")[0]}`);
        const trading = decisions.filter((d) => d.r.state === "trading");
        try {
          if (
            await sendTx(
              `pause ${trading.length} (result deferred)`,
              await Promise.all(
                trading.map((d) => live.pauseLive(B, me, false, d.r.address)),
              ),
              [bot],
            )
          )
            for (const d of trading) d.r.state = "paused";
        } catch (e) {
          log(`pause failed: ${String(e.message ?? e).split("\n")[0]}`);
        }
      }
    }
    async function settle(decisions) {
      const evidence = Buffer.from(
        JSON.stringify(
          {
            fixture: id,
            observedAt: new Date().toISOString(),
            source: FEED.source(id),
            regulationScore: score,
            goalOrder: goals.map((g) => g.side),
            decisions: decisions.map((d) => ({
              market: d.r.spec.address,
              slug: d.r.spec.slug,
              outcome: d.want,
              correction: d.correction,
            })),
            response: evidenceView(JSON.parse(bytes.toString())),
          },
          null,
          2,
        ),
      );
      const { uri } = await uploader(evidence, {
        documentType: "Prediction-Market-Evidence",
      });
      const hash = [...crypto.createHash("sha256").update(evidence).digest()];
      const ixs = await Promise.all(
        decisions.map((d) =>
          live.settleLive(
            B,
            me,
            false,
            d.r.address,
            d.want,
            { uri, hash },
            d.correction,
          ),
        ),
      );
      if (
        await sendTx(
          `settle ${decisions.map((d) => `${d.r.spec.slug}=${d.want}${d.correction ? " (correction)" : ""}`).join(", ")}`,
          ixs,
          [bot],
        )
      )
        for (const d of decisions) d.r.state = "result";
    }

    // 3. In regulation time, open the next-goal pair for this score, once
    // it is quiet: a goal still under review could take the score back and
    // void the pair, so nobody trades it until the quiet period has passed.
    if (
      send &&
      IN_REGULATION.has(status) &&
      !trigger &&
      now >= state.quietAfter &&
      !abandoned &&
      !stopped &&
      goals.length < MAX_GOAL
    ) {
      const at = {
        home: goals.filter((g) => g.side === "home").length,
        away: goals.filter((g) => g.side === "away").length,
      };
      for (const spec of nextGoal(
        rec.home,
        rec.away,
        at,
        fx.fixture.status.elapsed ?? 0,
      ))
        if (!rec.markets[spec.slug]?.seeded) {
          log(`opening ${spec.slug}: ${spec.name}`);
          try {
            await createMarket(rec, { ...spec, from: at }, fx);
          } catch (e) {
            log(
              `open ${spec.slug} failed: ${String(e.message ?? e).split("\n")[0]}`,
            );
          }
        }
    }

    // 4. Once it is quiet, send back stale orders and reopen what the bot paused.
    if (
      !trigger &&
      !over &&
      !abandoned &&
      !stopped &&
      now >= state.quietAfter
    ) {
      for (const r of reopenable(rows, state.pausedByBot, decided)) {
        const snap = await sh.readSharedBook(B, r.address);
        const cancels = snap
          ? await live.cancelAllLive(B, snap, me, false)
          : [];
        if (cancels.length)
          await sendTx(
            `${r.spec.slug}: send back ${cancels.length} orders`,
            cancels,
            [bot],
          );
        if (
          await sendTx(
            `${r.spec.slug}: reopen`,
            [await live.resumeLive(B, me, false, r.address)],
            [bot],
          )
        ) {
          r.state = "trading";
          state.pausedByBot = state.pausedByBot.filter(
            (s) => s !== r.spec.slug,
          );
        }
      }
    }

    // 5. Finalize results whose payout time passed (withdrawn ones too),
    // sweeping fees; stop when the match is over and every market is final.
    const final = await finalizeDue(B, bot, all, markets, now);

    if (send) {
      state.goals = goals;
      state.alerts = alerts;
      saveReport(rec);
    }
    if (!send) log("simulation: one pass done");
    if ((over || abandoned) && final) {
      log("every market is final");
      return true;
    }
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (mode === "find")
    await find(
      arg,
      rest.find((a) => !a.startsWith("--")),
    );
  else if (mode === "operator") await operator();
  else if (mode === "markets") await markets(arg);
  else if (mode === "run") await run(arg);
  else if (mode === "withdraw")
    await withdraw(
      arg,
      rest.filter((a) => !a.startsWith("--")),
    );
  else {
    console.error(
      "usage: gameday-live.mjs find|operator|markets|run|withdraw …",
    );
    process.exit(2);
  }
  process.exit(0);
}
