#!/usr/bin/env node
/** Proposes or finalizes outcomes on past-due devnet markets.
 *   EVIDENCE_REF=<pushed commit> node scripts/devnet-propose.mjs propose [--send]
 *   node scripts/devnet-propose.mjs finalize [--send]
 * Without --send every transaction is only simulated. Evidence files live in
 * docs/devnet/evidence and name the market, the outcome and its sources. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTypeScript } from "./support/typescript.mjs";

const require = createRequire(import.meta.url);
const { AnchorProvider, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");
const o = loadTypeScript(new URL("../lib/outcomia.ts", import.meta.url));
const clubs = loadTypeScript(new URL("../lib/clubs.ts", import.meta.url));
const disputes = loadTypeScript(new URL("../lib/disputes.ts", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = path.join(root, "docs/devnet/evidence");
const [mode, flag] = process.argv.slice(2);
assert.ok(["propose", "finalize"].includes(mode), "propose or finalize");
const load = (f, i) => {
  const s = JSON.parse(fs.readFileSync(f, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(i === undefined ? s : s[i]));
};
const admin = load(path.join(os.homedir(), ".config/solana/id.json"));
const conn = new Connection(
  process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
  "confirmed",
);
const idl = JSON.parse(
  fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const programFor = (kp) =>
  new Program(
    idl,
    new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }),
  );
const P = programFor(admin);

for (const file of fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort()) {
  const bytes = fs.readFileSync(path.join(dir, file));
  const e = JSON.parse(bytes);
  const market = new PublicKey(e.market);
  const multi = e.kind === "multi";
  const account = multi
    ? P.account.multiOutcomeMarket
    : P.account.predictionMarket;
  const mk = await account.fetch(market);
  const dispute = disputes.marketDisputePda(market);
  let ix, signer;
  if (mode === "propose") {
    if (mk.proposal) {
      console.log(`skip ${file}: already proposed`);
      continue;
    }
    const uri = `https://raw.githubusercontent.com/kunal171/outcomia/${process.env.EVIDENCE_REF}/docs/devnet/evidence/${file}`;
    const remote = Buffer.from(await (await fetch(uri)).arrayBuffer());
    assert.ok(remote.equals(bytes), `${file}: published evidence differs`);
    const hash = [...crypto.createHash("sha256").update(bytes).digest()];
    const resolver = (multi ? mk.terms : mk).resolver;
    // The club smoke test belongs to a generated wallet kept under target/.
    signer = resolver.equals(admin.publicKey)
      ? admin
      : load(
          path.join(
            root,
            "target/deploy-history/2026-11-22-clubs/smoke-wallets-attempt4.json",
          ),
          0,
        );
    assert.ok(
      resolver.equals(signer.publicKey),
      `${file}: no key for the resolver`,
    );
    const program = programFor(signer);
    if (e.kind === "club") {
      const binding = await P.account.clubMarket.fetch(
        clubs.clubMarketPda(market),
      );
      ix = await clubs.proposeClubPredictionInstruction(
        program,
        signer.publicKey,
        binding.club,
        market,
        e.outcome,
        uri,
        hash,
        false,
      );
    } else {
      const label = e.outcome;
      const value =
        !multi || label === "invalid"
          ? { [label]: {} }
          : { winner: [[mk.terms.outcomeLabels.indexOf(label)]] };
      if (multi && label !== "invalid")
        assert.ok(
          mk.terms.outcomeLabels.includes(label),
          `${file}: unknown outcome`,
        );
      ix = await program.methods[
        multi ? "proposeMultiOutcome" : "proposePrediction"
      ](value, uri, hash, false)
        .accountsPartial({
          resolver: signer.publicKey,
          market,
          adminRecord: o.deriveAdminRecordPda(signer.publicKey),
          disputeConfig: disputes.disputeConfigPda(),
          dispute,
        })
        .instruction();
    }
  } else {
    if (!mk.proposal || mk.finalOutcome) {
      console.log(`skip ${file}: nothing to finalize`);
      continue;
    }
    signer = admin;
    ix =
      e.kind === "club"
        ? await clubs.advanceClubPredictionInstruction(P, market, 2)
        : await P.methods[multi ? "advanceMultiOutcome" : "advancePrediction"](
            2,
          )
            .accountsPartial({ market, dispute })
            .instruction();
  }
  const tx = new Transaction().add(ix);
  tx.feePayer = signer.publicKey;
  if (flag === "--send") {
    try {
      const sig = await sendAndConfirmTransaction(conn, tx, [signer]);
      console.log(`ok ${file}: ${e.outcome} ${sig}`);
    } catch (cause) {
      console.log(`fail ${file}: ${String(cause.message).split("\n")[0]}`);
      process.exitCode = 1;
    }
  } else {
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const r = await conn.simulateTransaction(tx);
    console.log(
      `simulate ${file}: ${r.value.err ? JSON.stringify(r.value.err) + " " + (r.value.logs ?? []).slice(-3).join(" | ") : "ok"}`,
    );
  }
  await new Promise((r) => setTimeout(r, 1500));
}
