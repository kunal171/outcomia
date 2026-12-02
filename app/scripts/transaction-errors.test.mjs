import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const e = loadTypeScript(new URL("../lib/transactions/errors.ts", import.meta.url));

// The real failure from a "Sell all" with too little collateral.
const SIMULATION = `Simulation failed. Message: Transaction simulation failed: Error processing Instruction 2: custom program error: 0x17b5. Logs: [ "Program log: Instruction: MatchSharedOrder", "Program log: AnchorError occurred. Error Code: InsufficientFreeBalance. Error Number: 6069. Error Message: Insufficient free balance." ]`;

test("a program rejection becomes one plain sentence and keeps the raw text", () => {
  const r = e.explainError(new Error(SIMULATION));
  assert.equal(r.code, "InsufficientFreeBalance");
  assert.match(r.message, /^Not enough free balance/);
  assert.doesNotMatch(r.message, /0x|Simulation|Program/);
  assert.equal(r.detail.includes("0x17b5"), true);
});

test("hex codes and simulation JSON resolve to the same error", () => {
  assert.equal(e.programErrorCode("custom program error: 0x17b5"), 6069);
  assert.equal(e.programErrorCode('{"InstructionError":[2,{"Custom":6069}]}'), 6069);
  const logs = Object.assign(new Error('Simulation failed: {"InstructionError":[2,{"Custom":6069}]}'), { logs: [] });
  assert.equal(e.programErrorName(logs), "InsufficientFreeBalance");
});

test("unknown program errors fall back to the program's own message", () => {
  const r = e.explainError(new Error("custom program error: 0x1770"));
  assert.equal(r.code, "MarketPaused");
  assert.equal(r.message, "This market is paused. Try again later.");
});

test("wallet, fee, expiry and network failures read plainly", () => {
  const cases = [
    ["WalletSignTransactionError: User rejected the request.", /cancelled the request/],
    ["Attempt to debit an account but found no record of a prior credit.", /network fee/],
    ["TransactionExpiredBlockheightExceededError: Signature x has expired: block height exceeded.", /expired/],
    ["TypeError: Failed to fetch", /Network problem/],
  ];
  for (const [raw, expected] of cases) assert.match(e.explainError(new Error(raw)).message, expected);
});

test("a wallet rejection wins over logs from the wallet's own simulation", () => {
  const r = e.explainError(new Error(`User rejected the request. ${SIMULATION}`));
  assert.match(r.message, /cancelled/);
});

test("short app messages pass through; long raw text does not", () => {
  assert.equal(e.explainError(new Error("Enter positive price and quantity")).message, "Enter positive price and quantity");
  assert.match(e.explainError(new Error("Error processing Instruction 3: weird")).message, /^The transaction failed/);
  const friendly = new e.FriendlyError({ message: "Plain", detail: "raw" });
  assert.equal(e.explainError(friendly).message, "Plain");
});
