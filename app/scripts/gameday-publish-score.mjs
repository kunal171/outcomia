/** Publish a reviewed, complete stat snapshot for a registered fixture. */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { scoreMatch } from "../lib/gameday-scoring.ts";

function query(sql, values) {
  const vars = Object.entries(values).flatMap(([key, value]) => [
    "-v",
    `${key}=${value}`,
  ]);
  const result = spawnSync(
    "psql",
    ["-XAtq", "-v", "ON_ERROR_STOP=1", ...vars],
    {
      input: sql,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  if (result.error || result.status !== 0)
    throw new Error("PostgreSQL command failed.");
  return result.stdout.trim();
}

function main() {
  const [file, flag, ...rest] = process.argv.slice(2);
  if (!file || (flag && flag !== "--write") || rest.length)
    throw new Error(
      "Usage: node scripts/gameday-publish-score.mjs score.json [--write]",
    );
  const input = JSON.parse(readFileSync(file, "utf8"));
  if (
    !input ||
    typeof input.fixture !== "string" ||
    !/^[\w-]{1,64}$/.test(input.fixture) ||
    !Number.isInteger(input.revision) ||
    input.revision < 1 ||
    input.revision > 2147483647
  )
    throw new Error("Specify a fixture ID and a positive integer revision.");

  const { fixture, revision } = input;
  const record = query(
    "SELECT starters FROM gameday_fixtures WHERE id=:'fixture';",
    { fixture },
  );
  if (!record) throw new Error("Fixture is not registered.");
  const score = scoreMatch(input, JSON.parse(record));
  if (!flag) {
    console.log(JSON.stringify(score, null, 2));
    return;
  }
  // One conditional update prevents concurrent or stale snapshots from
  // overwriting a newer result, and keeps a finished match out of live state.
  const saved = query(
    `
    UPDATE gameday_fixtures SET match_score=:'score'::jsonb, score_revision=:'revision'::integer
    WHERE id=:'fixture' AND kickoff <= statement_timestamp()
      AND NOT score_archived
      AND score_revision < :'revision'::integer
      AND (:'state' <> 'live' OR (match_score->>'state' IS DISTINCT FROM 'final'
           AND match_score->>'state' IS DISTINCT FROM 'void'))
    RETURNING score_revision;
  `,
    { fixture, revision, state: score.state, score: JSON.stringify(score) },
  );
  if (!saved)
    throw new Error(
      "Kickoff has not passed, revision is stale, or the result is already closed.",
    );
  console.log(`Published revision ${saved} for ${fixture}.`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
