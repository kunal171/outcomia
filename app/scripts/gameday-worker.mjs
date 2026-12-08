/** Run on the operator host alongside the indexer. Each loop retries on its
 * own schedule so slow feed requests cannot delay paid kickoff processing. */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";
import { arweaveUploader } from "./support/arweave.mjs";
import { publishArchive, queueArchives } from "./support/gameday/archives.mjs";
import { jsonQuery } from "./support/gameday/database.mjs";
import { footballFeed } from "./support/gameday/football.mjs";
import { discoverFixtures, openLineups } from "./support/gameday/lineups.mjs";

const env = process.env;
const leagueIds = (env.GAMEDAY_LEAGUE_IDS ?? "")
  .split(",")
  .map((id) => id.trim());
if (
  leagueIds.some(
    (id) =>
      !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) < 1,
  )
)
  throw new Error(
    "Set GAMEDAY_LEAGUE_IDS to the supported API-Football league IDs.",
  );
const leagues = new Set(leagueIds.map(Number));
const funded = env.GAMEDAY_ENTRY_MODE === "paid";
if (!funded && env.GAMEDAY_ENTRY_MODE !== "free")
  throw new Error("Set GAMEDAY_ENTRY_MODE to free or paid.");
if (funded) {
  if (
    !env.SOLANA_RPC_URL ||
    !env.GAMEDAY_OPERATOR_KEY ||
    !/^\d{1,4}$/.test(env.GAMEDAY_FEE_BPS ?? "") ||
    Number(env.GAMEDAY_FEE_BPS) > 1000 ||
    !env.GAMEDAY_RULES_URL ||
    !env.GAMEDAY_RULES_FILE
  )
    throw new Error(
      "Set the Solana operator, RPC, fee and published rules for paid fixtures.",
    );
  readFileSync(env.GAMEDAY_RULES_FILE);
}
if (!env.GAMEDAY_ARCHIVE_KEY)
  throw new Error(
    "Set GAMEDAY_ARCHIVE_KEY to a local Turbo Solana keypair file.",
  );
const upload = arweaveUploader(
  Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(env.GAMEDAY_ARCHIVE_KEY, "utf8"))),
  ),
);
const feed = footballFeed(env);
const command = promisify(execFile);
const script = fileURLToPath(new URL("./gameday-funded.mjs", import.meta.url));
const shutdown = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => shutdown.abort());
}

async function chain(action, fixture, ...args) {
  const { stdout } = await command(
    process.execPath,
    [script, action, fixture, ...args],
    {
      signal: shutdown.signal,
      timeout: 120000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  return stdout.trim();
}

function report(context, error) {
  // execFile embeds its argv in errors. Keep child command arguments and
  // provider error bodies out of logs.
  const message = error?.cmd ? "funded command failed" : error.message;
  if (!shutdown.signal.aborted) console.error(`GameDay ${context}: ${message}`);
}

async function every(interval, name, run) {
  while (!shutdown.signal.aborted) {
    try {
      await run();
    } catch (error) {
      report(name, error);
    }
    await delay(interval, undefined, { signal: shutdown.signal }).catch(
      (error) => {
        if (error.name !== "AbortError") throw error;
      },
    );
  }
}

const finished = new Set();
async function driveKickoffs() {
  const fixtures = jsonQuery(`
    SELECT to_json(id) FROM gameday_fixtures
    WHERE automated AND paid_address IS NOT NULL AND NOT entries_pending AND kickoff <= now()
      AND NOT EXISTS (
        SELECT 1 FROM gameday_archives WHERE fixture=gameday_fixtures.id AND kind='result'
      )
    ORDER BY kickoff DESC;
  `);
  // Run a bounded group concurrently so one fixture cannot hold the next
  // fixture's opening draw behind it. The program rejects duplicate pairing.
  const pending = fixtures.filter((fixture) => !finished.has(fixture));
  for (let i = 0; i < pending.length && !shutdown.signal.aborted; i += 4) {
    await Promise.all(
      pending.slice(i, i + 4).map(async (id) => {
        try {
          if ((await chain("tick", id)).split("\n").at(-1) === "complete")
            finished.add(id);
        } catch (error) {
          report(id, error);
        }
      }),
    );
  }
}

await Promise.all([
  every(5 * 60 * 1000, "schedule", () => discoverFixtures(feed, leagues)),
  every(30 * 1000, "lineups", () =>
    openLineups(feed, {
      funded,
      report,
      register: (id) =>
        chain(
          "register",
          id,
          env.GAMEDAY_FEE_BPS,
          env.GAMEDAY_RULES_URL,
          env.GAMEDAY_RULES_FILE,
        ),
    }),
  ),
  every(15000, "archive queue", () =>
    queueArchives(
      async (id) => JSON.parse(await chain("archive-state", id)),
      report,
    ),
  ),
  every(5000, "archive publication", () => publishArchive(upload)),
  ...(funded ? [every(5000, "kickoff", driveKickoffs)] : []),
]);
