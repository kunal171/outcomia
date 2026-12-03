#!/usr/bin/env node
/** Closes every filled or cancelled shared, club and multi-outcome order.
 *   node scripts/close-finished-orders.mjs [--send]
 * Anyone may close a finished order; the rent always goes to its owner, and the
 * signer pays only transaction fees. Without --send it only counts them.
 * Needs the program with close_finished_shared_order (2026-12 release). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");

const send = process.argv.includes("--send");
const signer = Keypair.fromSecretKey(
  Uint8Array.from(
    JSON.parse(
      fs.readFileSync(
        process.env.SOLANA_KEYPAIR ||
          path.join(os.homedir(), ".config/solana/id.json"),
        "utf8",
      ),
    ),
  ),
);
const conn = new Connection(
  process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
  "confirmed",
);
const idl = JSON.parse(
  fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const program = new Program(
  idl,
  new AnchorProvider(conn, new Wallet(signer), { commitment: "confirmed" }),
);
// Each close adds two accounts; 10 per transaction stays well under the size limit.
const PER_TRANSACTION = 10;

for (const [label, account, method] of [
  ["shared and club", program.account.sharedOrder, "closeFinishedSharedOrder"],
  [
    "multi-outcome",
    program.account.multiOutcomeOrder,
    "closeFinishedMultiOutcomeOrder",
  ],
]) {
  const finished = (await account.all()).filter(
    (r) => !("open" in r.account.status),
  );
  console.log(`${label}: ${finished.length} finished orders`);
  if (!send) continue;
  for (let i = 0; i < finished.length; i += PER_TRANSACTION) {
    const tx = new Transaction();
    for (const r of finished.slice(i, i + PER_TRANSACTION))
      tx.add(
        await program.methods[method]()
          .accountsStrict({ order: r.publicKey, owner: r.account.owner })
          .instruction(),
      );
    const signature = await sendAndConfirmTransaction(conn, tx, [signer]);
    console.log(`  closed ${i + tx.instructions.length}: ${signature}`);
  }
}
