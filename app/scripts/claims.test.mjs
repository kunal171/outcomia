// Wallet "Claim all": which positions pay, and how redeems are packed into
// transactions that Solana accepts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const {
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} = require("@solana/web3.js");
const { BN } = require("@anchor-lang/core");
const claims = loadTypeScript(new URL("../lib/claims.ts", import.meta.url));
const prediction = loadTypeScript(
  new URL("../lib/prediction.ts", import.meta.url),
);

const key = () => Keypair.generate().publicKey;
const ID = new Uint8Array(32).fill(7);
const PAYOUT = new BN(1_000_000); // 1 token with 6 decimals
const market = (outcome, status = "resolved", overrides = {}) => ({
  marketId: [...ID],
  status: { [status]: {} },
  finalOutcome: outcome ? { [outcome]: {} } : null,
  payoutPerContract: PAYOUT,
  collateralMint: key(),
  collateralVault: key(),
  ...overrides,
});
const position = (yes, no, { yesLocked = 0, noLocked = 0 } = {}) => ({
  market: key(),
  yesFree: new BN(yes),
  noFree: new BN(no),
  yesLocked: new BN(yesLocked),
  noLocked: new BN(noLocked),
});

test("payout counts free contracts on the winning side; Invalid pays half", () => {
  const p = position(3, 5);
  assert.equal(claims.redeemablePayout(market("yes"), p).toString(), "3000000");
  assert.equal(claims.redeemablePayout(market("no"), p).toString(), "5000000");
  assert.equal(
    claims.redeemablePayout(market("invalid"), p).toString(),
    "4000000",
  );
  // Proposed but not final: nothing to claim yet.
  assert.equal(
    claims.redeemablePayout(market("yes", "proposed"), p).toString(),
    "0",
  );
  assert.equal(claims.redeemablePayout(market(null), p).toString(), "0");
});

test("claims list only positions that pay, and mark club markets", () => {
  const winner = position(0, 100, { noLocked: 2 });
  const loser = position(10, 0);
  const club = position(4, 0);
  club.market = prediction.deriveClubPredictionMarketPda(ID);
  const list = claims.claimsFrom([
    {
      balance: winner,
      market: market("no"),
      metadata: { displayName: "JUP above $0.225", quoteSymbol: "tUSDC" },
    },
    { balance: loser, market: market("no"), metadata: null },
    { balance: position(1, 1), market: null, metadata: null },
    { balance: club, market: market("yes"), metadata: null },
  ]);
  assert.equal(list.length, 2);
  const [first, second] = list;
  assert.ok(first.market.equals(winner.market));
  assert.equal(first.payout.toString(), "100000000");
  assert.equal(first.name, "JUP above $0.225");
  assert.equal(first.symbol, "tUSDC");
  assert.equal(first.decimals, 6);
  assert.equal(first.locked, true);
  assert.equal(first.club, false);
  // Redeeming takes every free contract, the losing side included.
  assert.equal(first.yes.toString(), "0");
  assert.equal(first.no.toString(), "100");
  assert.equal(second.club, true);
  assert.equal(second.symbol, "Collateral");
  assert.equal(second.locked, false);
});

// A redeem-shaped instruction: 11 accounts, 4 of them unique to the market.
const program = key();
const shared = [key(), key(), key(), key(), key(), key()];
function redeem(owner) {
  const keys = [
    { pubkey: owner, isSigner: true, isWritable: true },
    ...[key(), key(), key(), key()].map((pubkey) => ({
      pubkey,
      isSigner: false,
      isWritable: true,
    })),
    ...shared.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })),
  ];
  return new TransactionInstruction({
    programId: program,
    keys,
    data: Buffer.alloc(24, 1),
  });
}

test("transaction size matches a real serialized transaction", () => {
  const owner = key();
  const instructions = [redeem(owner), redeem(owner)];
  const tx = new Transaction();
  tx.feePayer = owner;
  tx.recentBlockhash = PublicKey.default.toBase58();
  tx.add(...instructions);
  const real = tx.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  }).length;
  assert.equal(claims.transactionBytes(instructions, owner), real);
});

test("redeems pack into as few transactions as fit, in order", () => {
  const owner = key();
  const groups = Array.from({ length: 12 }, () => [redeem(owner)]);
  const batches = claims.packInstructions(groups, owner);
  assert.ok(batches.length > 1 && batches.length < 12, `${batches.length}`);
  // Same instructions, same order (arrays come from the loader's sandbox).
  const packed = batches.flat();
  assert.equal(packed.length, groups.length);
  groups.flat().forEach((ix, i) => assert.equal(packed[i], ix));
  for (const batch of batches)
    assert.ok(
      claims.transactionBytes(batch, owner) <= claims.TRANSACTION_BYTES,
    );
  // Each batch is full: the next group would not have fit.
  for (let i = 0; i + 1 < batches.length; i++)
    assert.ok(
      claims.transactionBytes([...batches[i], batches[i + 1][0]], owner) >
        claims.TRANSACTION_BYTES,
    );
});

test("a group is never split, and one that cannot fit is an error", () => {
  const owner = key();
  const setup = redeem(owner);
  const groups = [[redeem(owner)], [setup, redeem(owner)], [redeem(owner)]];
  const batches = claims.packInstructions(groups, owner, 700);
  const at = batches.findIndex((b) => b.includes(setup));
  assert.equal(batches[at][batches[at].indexOf(setup) + 1], groups[1][1]);
  assert.throws(
    () => claims.packInstructions([[redeem(owner), redeem(owner)]], owner, 300),
    /does not fit/,
  );
});
