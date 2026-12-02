// Challenge links, permissions, terms and instruction encoding, offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url),
  { BN, Program } = require("@anchor-lang/core"),
  { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const idl = JSON.parse(
  readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const ch = loadTypeScript(new URL("../lib/challenges.ts", import.meta.url));
const p = new Program(idl, {
  connection: new Connection("http://127.0.0.1:8899"),
});
const key = (n) => new PublicKey(Buffer.alloc(32, n));
const bn = (n) => new BN(String(n));
const creator = key(1),
  friend = key(2),
  stranger = key(9),
  market = key(3),
  mint = key(5);

test("a link carries the key after # and decodes back to it", () => {
  const link = Keypair.generate();
  const path = ch.challengePath(market, creator, bn(42), link);
  const [base, hash] = path.split("#");
  assert.equal(base, `/d/${market.toBase58()}/${creator.toBase58()}/42`);
  const back = ch.linkKeyFromHash(`#${hash}`);
  assert.ok(back.publicKey.equals(link.publicKey));
  assert.equal(ch.challengePath(market, creator, bn(42)), base);
  for (const bad of ["", "#k=", "#k=0OIl", "#k=abc", "#x=1"])
    assert.equal(ch.linkKeyFromHash(bad), null, bad);
});

test("only the invited wallet or the link holder may accept, never the creator", () => {
  const link = Keypair.generate();
  const byWallet = { creator, invitee: friend };
  assert.ok(ch.canAccept(byWallet, friend, null));
  assert.ok(!ch.canAccept(byWallet, stranger, null));
  assert.ok(!ch.canAccept(byWallet, null, null));
  const byLink = { creator, invitee: link.publicKey };
  assert.ok(ch.canAccept(byLink, stranger, link));
  assert.ok(!ch.canAccept(byLink, stranger, Keypair.generate()));
  assert.ok(!ch.canAccept(byLink, creator, link));
});

test("terms: YES at 60¢ × 10 means the friend stakes 4 to win 10, no fee", () => {
  const t = ch.challengeTerms(
    {
      outcome: { yes: {} },
      price: bn(600_000),
      quantity: bn(10),
      stake: bn(6_000_000),
    },
    bn(1_000_000),
  );
  assert.equal(t.creatorOutcome, "yes");
  assert.equal(t.acceptorOutcome, "no");
  assert.equal(t.acceptorStake.toString(), "4000000");
  assert.equal(t.payout.toString(), "10000000");
});

test("ids are random u64 values and addresses are per creator", () => {
  const a = ch.newChallengeId(),
    b = ch.newChallengeId();
  assert.ok(!a.eq(b));
  assert.ok(a.bitLength() <= 64);
  assert.ok(
    !ch
      .challengePda(p.programId, market, creator, a)
      .equals(ch.challengePda(p.programId, market, friend, a)),
  );
});

test("instructions encode the program's accounts and arguments", async () => {
  const id = bn(7);
  const create = await ch.createChallengeInstruction(p, {
    creator,
    market,
    mint,
    id,
    outcome: "no",
    price: bn(300_000),
    quantity: bn(4),
    invitee: friend,
  });
  const decoded = p.coder.instruction.decode(create.data);
  assert.equal(decoded.name, "createChallenge");
  assert.ok("no" in decoded.data.outcome);
  assert.ok(decoded.data.invitee.equals(friend));
  const address = ch.challengePda(p.programId, market, creator, id);
  assert.ok(create.keys.some((k) => k.pubkey.equals(address)));
  const account = {
    market,
    creator,
    challengeId: id,
    invitee: friend,
    outcome: { no: {} },
    price: bn(300_000),
    quantity: bn(4),
    stake: bn(1_200_000),
    createdAt: bn(0),
    bump: 255,
  };
  const link = Keypair.generate();
  const accept = await ch.acceptChallengeInstruction(p, {
    acceptor: stranger,
    invite: link.publicKey,
    challenge: address,
    account,
    mint,
  });
  assert.equal(p.coder.instruction.decode(accept.data).name, "acceptChallenge");
  const signers = accept.keys
    .filter((k) => k.isSigner)
    .map((k) => k.pubkey.toBase58());
  assert.deepEqual(
    signers.sort(),
    [stranger.toBase58(), link.publicKey.toBase58()].sort(),
  );
  const cancel = await ch.cancelChallengeInstruction(p, {
    signer: creator,
    challenge: address,
    account,
    mint,
  });
  assert.equal(p.coder.instruction.decode(cancel.data).name, "cancelChallenge");
});

test("closed challenges are told apart by their last transaction", () => {
  assert.equal(
    ch.closedHow(["Program log: Instruction: AcceptChallenge"]),
    "accepted",
  );
  assert.equal(
    ch.closedHow(["Program log: Instruction: CancelChallenge"]),
    "canceled",
  );
  assert.equal(ch.closedHow(["Program log: Instruction: Other"]), null);
  assert.equal(ch.closedHow(null), null);
});
