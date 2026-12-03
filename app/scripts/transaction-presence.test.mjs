import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const p = loadTypeScript(new URL("../lib/transactions/presence.ts", import.meta.url));

const HIDDEN = Object.freeze({ shown: null, leaving: false });
const tx = (id, stage = "checking") => ({ id, stage, mascot: 0 });

test("nothing shown and nothing arriving stays hidden", () => {
  const next = p.nextPresence(HIDDEN, null);
  assert.equal(next.shown, null);
  assert.equal(next.leaving, false);
});

test("a transaction arriving while hidden is shown at once", () => {
  const t = tx(1);
  const next = p.nextPresence(HIDDEN, t);
  assert.equal(next.shown, t);
  assert.equal(next.leaving, false);
});

test("an updated transaction with the same id replaces the shown copy", () => {
  const before = tx(1, "checking");
  const after = tx(1, "sending");
  const shown = p.nextPresence(HIDDEN, before);
  const next = p.nextPresence(shown, after);
  assert.equal(next.shown, after);
  assert.equal(next.leaving, false);
});

test("clearing the store while shown keeps the last transaction and starts leaving", () => {
  const t = tx(1, "confirmed");
  const shown = p.nextPresence(HIDDEN, t);
  const next = p.nextPresence(shown, null);
  assert.equal(next.shown, t);
  assert.equal(next.leaving, true);
});

test("clearing again while already leaving returns the same presence", () => {
  const leaving = p.nextPresence(p.nextPresence(HIDDEN, tx(1, "confirmed")), null);
  assert.equal(p.nextPresence(leaving, null), leaving);
});

test("a new transaction during the exit replaces the leaving one at once", () => {
  const fresh = tx(2);
  const leaving = p.nextPresence(p.nextPresence(HIDDEN, tx(1, "confirmed")), null);
  const next = p.nextPresence(leaving, fresh);
  assert.equal(next.shown, fresh);
  assert.equal(next.leaving, false);
});

test("finishLeave drops the transaction only while it is leaving", () => {
  const t = tx(1, "failed");
  const leaving = p.nextPresence(p.nextPresence(HIDDEN, t), null);
  const done = p.finishLeave(leaving);
  assert.equal(done.shown, null);
  assert.equal(done.leaving, false);

  const shown = p.nextPresence(HIDDEN, t);
  assert.equal(p.finishLeave(shown), shown, "not leaving: unchanged");
  assert.equal(p.finishLeave(HIDDEN), HIDDEN, "hidden: unchanged");
});

test("a full cycle ends hidden once the exit has finished", () => {
  let state = p.nextPresence(HIDDEN, tx(1, "confirmed"));
  state = p.nextPresence(state, null);
  assert.equal(state.leaving, true);
  state = p.finishLeave(state);
  assert.equal(state.shown, null);
  assert.equal(state.leaving, false);
});

test("the helpers never mutate their inputs", () => {
  const t = tx(1, "confirmed");
  const shown = Object.freeze({ shown: t, leaving: false });
  const leaving = Object.freeze(p.nextPresence(shown, null));
  assert.equal(shown.leaving, false, "shown is untouched");
  assert.equal(leaving.leaving, true, "leaving is untouched");
  assert.doesNotThrow(() => p.nextPresence(leaving, tx(2)));
  assert.doesNotThrow(() => p.finishLeave(leaving));
});
