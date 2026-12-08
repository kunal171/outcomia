import { spawnSync } from "node:child_process";

/** Use the existing libpq connection. psql's :'name' expansion quotes data
 * as SQL literals, including provider strings and the serialized lineup. */
export function query(sql, values = {}) {
  const variables = Object.entries(values).flatMap(([key, value]) => [
    "-v",
    `${key}=${value}`,
  ]);
  const result = spawnSync(
    "psql",
    ["-XAtq", "-v", "ON_ERROR_STOP=1", ...variables],
    {
      input: sql,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      timeout: 15000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error("PostgreSQL command failed.");
  return result.stdout.trim();
}

export function jsonQuery(sql, values) {
  const rows = query(sql, values);
  return rows ? rows.split("\n").map((row) => JSON.parse(row)) : [];
}
