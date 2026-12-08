/** Register a reviewed starting XI for each club using the configured psql connection. */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  POSITIONS,
  countPositions,
  POSITION_LIMITS,
} from "../lib/team-pick.ts";

function main() {
  const [file, flag, ...rest] = process.argv.slice(2);
  if (!file || (flag && flag !== "--write") || rest.length) {
    throw new Error(
      "Usage: node scripts/gameday-register-fixture.mjs fixture.json [--write]",
    );
  }
  const { id, title, kickoff, starters } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
    typeof title !== "string" ||
    !title.trim() ||
    Array.from(title).length > 120 ||
    typeof kickoff !== "string" ||
    !/(Z|[+-]\d{2}:\d{2})$/.test(kickoff) ||
    !(Date.parse(kickoff) > Date.now())
  ) {
    throw new Error(
      "Use a fixture ID, a short title and a future kickoff with an explicit timezone.",
    );
  }
  if (
    !Array.isArray(starters) ||
    starters.length !== 22 ||
    starters.some(
      (p) =>
        !p ||
        typeof p.id !== "string" ||
        !/^[\w-]{1,64}$/.test(p.id) ||
        typeof p.name !== "string" ||
        !p.name.trim() ||
        Array.from(p.name).length > 100 ||
        !Number.isInteger(p.number) ||
        p.number < 1 ||
        p.number > 999 ||
        !POSITIONS.includes(p.position) ||
        !["home", "away"].includes(p.club),
    ) ||
    new Set(starters.map((p) => p.id)).size !== 22 ||
    ["home", "away"].some(
      (club) => starters.filter((p) => p.club === club).length !== 11,
    )
  ) {
    throw new Error(
      "Supply 11 confirmed starters per club with unique player IDs and valid positions.",
    );
  }
  const counts = countPositions(starters);
  if (POSITIONS.some((p) => counts[p] < POSITION_LIMITS[p].min)) {
    throw new Error("This roster cannot form a legal team.");
  }
  if (!flag) {
    console.log(
      `Validated ${title} (${id}) at ${kickoff}. Use --write to register it.`,
    );
    return;
  }
  const sql = `
    INSERT INTO gameday_fixtures(id, title, kickoff, starters)
    VALUES (:'id', :'title', :'kickoff'::timestamptz, :'starters'::jsonb);
  `;
  // psql variables with :'name' are quoted SQL literals. Configure the
  // connection with libpq environment variables or PGSERVICE.
  const result = spawnSync(
    "psql",
    [
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `id=${id}`,
      "-v",
      `title=${title.trim()}`,
      "-v",
      `kickoff=${kickoff}`,
      "-v",
      `starters=${JSON.stringify(starters)}`,
    ],
    { input: sql, stdio: ["pipe", "inherit", "inherit"] },
  );
  if (result.error || result.status !== 0)
    throw new Error("Fixture registration failed.");
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
