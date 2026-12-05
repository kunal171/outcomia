/** Source records for resolution evidence: what was fetched, when, and the
 * SHA-256 of the exact bytes. Only these records are published with the
 * evidence. The bytes stay in a local folder (`dir`, under target/), so a
 * resolver can show them in a dispute without re-publishing third-party
 * content. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function sourceRecorder(dir, transport = fetch) {
  // A long-running runner keeps only recent records; `dropped` keeps the
  // marks from `count()` valid.
  let records = [];
  let dropped = 0;
  function push(record) {
    records.push(record);
    if (records.length > 1000) {
      dropped += 500;
      records = records.slice(500);
    }
    return record;
  }
  function save(url, bytes, status) {
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, sha256), bytes);
    return push({
      url,
      retrievedAt: new Date().toISOString(),
      status,
      sha256,
      size: bytes.byteLength,
    });
  }
  return {
    /** A fetch that records every response it returns. */
    async fetch(input, init) {
      const response = await transport(input, init);
      const bytes = Buffer.from(await response.clone().arrayBuffer());
      save(String(input), bytes, response.status);
      return response;
    },
    /** Fetches `url` once and records it. A failed fetch is recorded with
     * its error, so the evidence still shows the source was tried. */
    async snapshot(url) {
      try {
        const response = await transport(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(20000),
        });
        return save(
          url,
          Buffer.from(await response.arrayBuffer()),
          response.status,
        );
      } catch (error) {
        return push({
          url,
          retrievedAt: new Date().toISOString(),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    /** Records made after `mark` (a previous `count()`). */
    since: (mark) => records.slice(Math.max(0, mark - dropped)),
    count: () => dropped + records.length,
  };
}
