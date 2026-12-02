import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const s = loadTypeScript(new URL("../lib/transactions/status.ts", import.meta.url));

test("each transaction gets a mascot, never the same one twice in a row", () => {
  let previous = null;
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const next = s.pickMascot(previous);
    assert(next >= 0 && next < s.MASCOT_COUNT);
    assert.notEqual(next, previous);
    seen.add(next);
    previous = next;
  }
  assert.equal(seen.size, s.MASCOT_COUNT, "every mascot appears");
  // The edges of Math.random stay in range.
  assert.equal(s.pickMascot(null, () => 0), 0);
  assert(s.pickMascot(0, () => 0.999999) < s.MASCOT_COUNT);
});

test("a new transaction starts at checking with a mascot", () => {
  const id = s.beginTransaction();
  const tx = s.currentTransaction();
  assert.equal(tx.id, id);
  assert.equal(tx.stage, "checking");
  assert(Number.isInteger(tx.mascot));
  s.dismissTransaction(id);
});
