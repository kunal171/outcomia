import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const h = loadTypeScript(new URL("../lib/challenge-history.ts", import.meta.url));
const plain = (v) => JSON.parse(JSON.stringify(v));
const ME = "me", FRIEND = "friend", OTHER = "other";
const ev = (challenge, instruction, time, args, accounts) => ({
  challenge, instruction, signature: `${challenge}-${instruction}`, blockTime: String(time), arguments: args, accounts,
});

test("history covers sent, received, accepted, withdrawn and expired", () => {
  const events = [
    ev("c1", "create_challenge", 100, { invitee: FRIEND, outcome: { yes: {} }, price: "600000", quantity: "5", challenge_id: "7" }, { creator: ME, market: "m1", challenge: "c1" }),
    ev("c1", "accept_challenge", 120, {}, { acceptor: FRIEND, creator: ME, market: "m1", challenge: "c1" }),
    ev("c2", "create_challenge", 130, { invitee: ME, outcome: "No", price: "400000", quantity: "2", challenge_id: "9" }, { creator: OTHER, market: "m2", challenge: "c2" }),
    ev("c2", "cancel_challenge", 140, {}, { signer: OTHER, creator: OTHER, market: "m2", challenge: "c2" }),
    ev("c3", "create_challenge", 150, { invitee: FRIEND, outcome: { no: {} }, price: "300000", quantity: "1", challenge_id: "1" }, { creator: ME, market: "m3", challenge: "c3" }),
    ev("c3", "cancel_challenge", 160, {}, { signer: FRIEND, creator: ME, market: "m3", challenge: "c3" }),
  ];
  const list = plain(h.buildChallengeHistory(ME, events, [], () => null, 1000));
  const by = Object.fromEntries(list.map((e) => [e.address, e]));
  assert.deepEqual([by.c1.role, by.c1.status, by.c1.acceptor, by.c1.outcome], ["sent", "accepted", FRIEND, "yes"]);
  assert.deepEqual([by.c2.role, by.c2.status, by.c2.outcome], ["received", "withdrawn", "no"]);
  assert.deepEqual([by.c3.role, by.c3.status], ["sent", "expired"], "closed by someone else after the market stopped");
  assert.deepEqual(list.map((e) => e.address), ["c3", "c2", "c1"], "newest first");
});

test("open accounts from the chain win, and expire when the market closed", () => {
  const open = [
    { address: "c4", market: "m4", creator: OTHER, invitee: ME, outcome: "yes", price: "500000", quantity: "3", challengeId: "2", createdAt: 900 },
    { address: "c5", market: "m5", creator: ME, invitee: FRIEND, outcome: "no", price: "200000", quantity: "4", challengeId: "3", createdAt: 950 },
  ];
  const close = (m) => (m === "m5" ? 500 : 5000);
  const list = plain(h.buildChallengeHistory(ME, [], open, close, 1000));
  const by = Object.fromEntries(list.map((e) => [e.address, e]));
  assert.deepEqual([by.c4.role, by.c4.status], ["received", "open"]);
  assert.deepEqual([by.c5.role, by.c5.status], ["sent", "expired"]);
});

test("an indexed open challenge missing from the chain is marked pending", () => {
  const events = [ev("c6", "create_challenge", 100, { invitee: ME }, { creator: OTHER, market: "m", challenge: "c6" })];
  const [e] = plain(h.buildChallengeHistory(ME, events, [], () => 50, 1000));
  assert.equal(e.pending, true);
  assert.equal(e.status, "open", "not marked expired: it closed some other way");
});

test("outcomes decode from every shape the indexer may use", () => {
  assert.equal(h.outcomeOf({ yes: {} }), "yes");
  assert.equal(h.outcomeOf({ No: {} }), "no");
  assert.equal(h.outcomeOf("Yes"), "yes");
  assert.equal(h.outcomeOf(null), null);
});
