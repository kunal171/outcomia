/** Devnet smoke test for club multi-outcome markets (#68, MC1–MC5).
 *
 *   node scripts/devnet-club-multi-smoke.mjs run      # create, trade, propose
 *   node scripts/devnet-club-multi-smoke.mjs finish   # after the club window
 *
 * In the "Outcomia Founders" club (owned by the super admin wallet), using
 * the app's own builders and a temporary second wallet:
 *  run:
 *   1. The owner pays the club's tUSDC deposit if it has none, and invites
 *      the trader, who accepts.
 *   2. A members-only 3-outcome market is created from staged terms, its
 *      buffer closed, its book initialized and trading opened.
 *   3. The owner splits sets and offers Alpha; the trader buys it through the
 *      app's trade planner (club fill). Fees split between book and club.
 *   4. The trader rests a Beta bid and leaves the club; the owner cancels the
 *      departed member's order and the trader's funds come back.
 *   5. The owner withdraws the club's fee share and anyone sweeps the book's
 *      share to the protocol treasury.
 *   6. A second, empty draft is created and settled after its close.
 *   7. After the close, the club admin proposes Alpha.
 *  finish (after the 5-day club dispute window):
 *   8. Finalize, both wallets redeem, settle the market.
 *
 * Markets are named "Smoke test - ..." so public discovery hides them. The
 * trader key stays under ignored target/; the report holds only addresses,
 * amounts and signatures.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadTypeScript } from "./support/typescript.mjs";

const require = createRequire(import.meta.url);
const { AnchorProvider, BN, Program, Wallet } = require("@anchor-lang/core");
const {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");
const {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  TOKEN_PROGRAM_ID,
} = require("@solana/spl-token");

const lib = (name) =>
  loadTypeScript(new URL(`../lib/${name}.ts`, import.meta.url));
const cm = lib("club-multi-outcome"),
  clubs = lib("clubs"),
  deposits = lib("club-deposits"),
  multi = lib("multi-outcome"),
  shared = lib("shared"),
  setup = lib("trading-setup"),
  sweep = lib("fee-sweep"),
  outcomia = lib("outcomia");

const root = fileURLToPath(new URL("../../", import.meta.url));
const privateDir = path.join(
  root,
  "target/deploy-history/2026-12-05-club-multi",
);
const stateFile = path.join(privateDir, "state.json");
const traderFile = path.join(privateDir, "smoke-trader.json");
const reportFile = path.join(root, "devnet/evidence/club-multi-smoke.json");
const stage = process.argv[2];
if (!["run", "finish"].includes(stage)) throw new Error("Use run or finish");

const CLUB = new PublicKey("4vuhxHEuWiWnKNQPrruuc1v1MmESGKUSPKW6wqDzZG8g");
const MINT = new PublicKey("FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd");
const UNIT = 1_000_000;
const LABELS = ["Alpha", "Beta", "Gamma"];

const connection = new Connection(
  process.env.RPC_URL ?? "https://api.devnet.solana.com",
  "confirmed",
);
const owner = Keypair.fromSecretKey(
  Uint8Array.from(
    JSON.parse(
      fs.readFileSync(
        path.join(os.homedir(), ".config/solana/id.json"),
        "utf8",
      ),
    ),
  ),
);
fs.mkdirSync(privateDir, { recursive: true });
if (!fs.existsSync(traderFile))
  fs.writeFileSync(
    traderFile,
    JSON.stringify([...Keypair.generate().secretKey]),
    {
      mode: 0o600,
    },
  );
const trader = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(traderFile, "utf8"))),
);
const idl = JSON.parse(
  fs.readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const program = (kp) =>
  new Program(idl, new AnchorProvider(connection, new Wallet(kp), {}));
const p = program(owner);

const report = fs.existsSync(reportFile)
  ? JSON.parse(fs.readFileSync(reportFile, "utf8"))
  : { club: CLUB.toBase58(), owner: owner.publicKey.toBase58(), steps: [] };
report.trader = trader.publicKey.toBase58();
const state = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, "utf8"))
  : {};
const save = () => {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
};

async function send(label, instructions, signers = [owner]) {
  const tx = new Transaction().add(...instructions);
  const signature = await sendAndConfirmTransaction(connection, tx, signers, {
    commitment: "confirmed",
  });
  console.log(`${label}: ${signature}`);
  report.steps.push({ step: label, signature });
  save();
  return signature;
}
/** A transaction the program must refuse with `error`. */
async function refused(label, instructions, signers, error) {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = signers[0].publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.sign(...signers);
  const sim = await connection.simulateTransaction(tx);
  const logs = (sim.value.logs ?? []).join("\n");
  assert.ok(sim.value.err, `${label} should fail`);
  assert.match(logs, new RegExp(error), `${label}: expected ${error}`);
  console.log(`${label}: refused with ${error}`);
  report.steps.push({ step: label, refused: error });
  save();
}
const waitUntil = async (ts, why) => {
  for (;;) {
    const slot = await connection.getSlot();
    const now = await connection.getBlockTime(slot);
    if (now >= ts) return;
    console.log(`waiting ${ts - now}s for ${why}`);
    await new Promise((r) => setTimeout(r, Math.min(30, ts - now + 2) * 1000));
  }
};
const balance = async (wallet) =>
  (
    await shared
      .sharedAccounts(p)
      .assetBalance.fetchNullable(shared.assetBalancePda(wallet, MINT))
  )?.free ?? new BN(0);

async function membership() {
  const snapshot = await clubs.readClub(p, CLUB);
  return {
    club: CLUB,
    clubMarket: clubs.clubMarketPda(new PublicKey(state.market)),
    membersOnly: true,
    members: new Set(snapshot.members.map((m) => m.wallet.toBase58())),
  };
}

/** Terms for a members-only club market closing at `closeTs`. */
async function terms(closeTs, question) {
  const hash = (s) => [...crypto.createHash("sha256").update(s).digest()];
  return {
    resolver: owner.publicKey,
    fallback: null,
    outcomeLabels: LABELS,
    questionHash: hash(question),
    rulesHash: hash(`${question} rules`),
    rulesUri: "https://outcomia.xyz/smoke/club-multi-outcome",
    closeTs: new BN(closeTs),
    earliestResolutionTs: null,
    resolutionDelaySeconds: new BN(60),
    payoutPerContract: new BN(UNIT),
    priceTick: new BN(10_000),
    quantityLot: new BN(3),
  };
}
async function create(label, closeTs, name) {
  const id = crypto.getRandomValues(new Uint8Array(32));
  const priceUpdate = await cm.clubPriceAccount(p, connection, CLUB);
  const plan = await cm.clubCreationTransactions(
    p,
    owner.publicKey,
    CLUB,
    id,
    MINT,
    await terms(closeTs, name),
    name,
    true,
    priceUpdate,
  );
  for (const [i, tx] of plan.uploads.entries())
    await send(`${label}: terms upload ${i + 1}`, tx.instructions);
  await send(`${label}: create`, plan.create.instructions);
  await send(`${label}: recover terms rent`, plan.cleanup.instructions);
  return plan.market;
}

async function run() {
  const now = Math.floor(Date.now() / 1000);
  // 1. Deposit, trader funding and membership.
  const club = await clubs.clubAccounts(p).club.fetch(CLUB);
  if ("none" in club.depositAsset) {
    const ownerToken = getAssociatedTokenAddressSync(MINT, owner.publicKey);
    await send("club deposit 100 tUSDC", [
      await deposits.depositClubUsdcInstruction(
        p,
        owner.publicKey,
        CLUB,
        MINT,
        ownerToken,
        100_000_000n,
      ),
    ]);
  }
  const traderToken = getAssociatedTokenAddressSync(MINT, trader.publicKey);
  if (!state.funded) {
    await send("fund trader", [
      SystemProgram.transfer({
        fromPubkey: owner.publicKey,
        toPubkey: trader.publicKey,
        lamports: 200_000_000,
      }),
      createAssociatedTokenAccountIdempotentInstruction(
        owner.publicKey,
        traderToken,
        trader.publicKey,
        MINT,
      ),
      createTransferCheckedInstruction(
        getAssociatedTokenAddressSync(MINT, owner.publicKey),
        MINT,
        traderToken,
        owner.publicKey,
        20 * UNIT,
        6,
      ),
    ]);
    state.funded = true;
  }
  const member = await clubs
    .clubAccounts(p)
    .clubMember.fetchNullable(shared.clubMemberPda(CLUB, trader.publicKey));
  if (!member) {
    await send("invite trader", [
      await clubs.inviteClubMemberInstruction(
        p,
        owner.publicKey,
        CLUB,
        trader.publicKey,
      ),
    ]);
    await send(
      "trader accepts",
      [
        await clubs.acceptClubInviteInstruction(
          program(trader),
          trader.publicKey,
          {
            club: CLUB,
            inviter: owner.publicKey,
          },
        ),
      ],
      [trader],
    );
  }

  // 2. Create, book, open.
  if (!state.market) {
    state.closeTs = now + 6 * 60;
    state.market = (
      await create("market", state.closeTs, "Smoke test - club multi-outcome")
    ).toBase58();
    report.market = state.market;
    save();
  }
  const market = new PublicKey(state.market);
  const m0 = await multi.multiAccounts(p).multiOutcomeMarket.fetch(market);
  assert.ok(cm.isClubMultiMarket(market, m0.marketId));
  if ("draft" in m0.status) {
    await send("init book", [
      await cm.clubBookInstruction(p, owner.publicKey, market, CLUB),
    ]);
    await send("open", [
      await cm.clubOpenInstruction(
        p,
        owner.publicKey,
        market,
        CLUB,
        await cm.clubPriceAccount(p, connection, CLUB),
      ),
    ]);
  }

  // Trading accounts for both wallets, then cash in.
  for (const [kp, amount] of [
    [owner, 10 * UNIT],
    [trader, 10 * UNIT],
  ]) {
    const target = {
      mints: [MINT],
      position: { kind: "club-multi", market },
    };
    const accounts = setup.setupAccounts(kp.publicKey, target);
    const infos = await connection.getMultipleAccountsInfo(
      accounts.map((a) => a.address),
    );
    const missing = setup.missingAccounts(p.programId, accounts, infos);
    if (missing.length) {
      const plan = await setup.buildSetup(
        program(kp),
        kp.publicKey,
        target,
        missing,
      );
      await send(
        `setup ${kp === owner ? "owner" : "trader"}`,
        plan.transaction.instructions,
        [kp],
      );
    }
    if ((await balance(kp.publicKey)).ltn(amount))
      await send(
        `deposit ${kp === owner ? "owner" : "trader"}`,
        [
          await program(kp)
            .methods.depositAsset(new BN(amount))
            .accountsStrict({
              ...shared.assetCustody(kp.publicKey, MINT),
              walletToken: getAssociatedTokenAddressSync(MINT, kp.publicKey),
              tokenProgram: TOKEN_PROGRAM_ID,
            })
            .instruction(),
        ],
        [kp],
      );
  }

  // 3. Split, offer, take through the planner.
  const club3 = await membership();
  const fee = (
    await outcomia
      .getOutcomiaAccounts(p)
      .protocolConfig.fetch(outcomia.deriveProtocolConfigPda())
  ).takerFeeBps;
  if (!state.traded) {
    await send("owner splits 6 sets", [
      await cm.clubCompleteSetInstruction(
        p,
        market,
        owner.publicKey,
        MINT,
        club3,
        new BN(6),
        true,
      ),
    ]);
    const offer = await multi.buildMultiTrade(
      p,
      market,
      await multi.multiAccounts(p).multiOutcomeMarket.fetch(market),
      ...Object.values(await multi.readMultiBook(p, market)),
      owner.publicKey,
      0,
      "ask",
      new BN(400_000),
      new BN(3),
      fee,
      true,
      [],
      null,
      club3,
    );
    await send("owner offers 3 Alpha at 0.40", offer.transaction.instructions);
    const take = await multi.buildMultiTrade(
      program(trader),
      market,
      await multi.multiAccounts(p).multiOutcomeMarket.fetch(market),
      ...Object.values(await multi.readMultiBook(p, market)),
      trader.publicKey,
      0,
      "bid",
      new BN(400_000),
      new BN(3),
      fee,
      true,
      [],
      null,
      club3,
    );
    assert.equal(take.remaining.toString(), "0");
    await send("trader buys 3 Alpha", take.transaction.instructions, [trader]);
    const binding = await clubs
      .clubAccounts(p)
      .clubMarket.fetch(clubs.clubMarketPda(market));
    const book = await multi
      .multiAccounts(p)
      .multiOutcomeBook.fetch(multi.multiBookPda(market));
    report.fees = {
      club: binding.accruedClubFees.toString(),
      book: book.accruedCollateralFees.toString(),
    };
    // Taker fee on 3 x 0.40, rounded up; the club's share follows the club
    // fee config (none on devnet means 0).
    const total = new BN(1_200_000).muln(fee).addn(9_999).divn(10_000);
    const share =
      (await p.account.clubFeeConfig.fetchNullable(shared.clubFeeConfigPda()))
        ?.clubShareBps ?? 0;
    const club = total.muln(share).divn(10_000);
    assert.equal(binding.accruedClubFees.toString(), club.toString());
    assert.equal(
      book.accruedCollateralFees.toString(),
      total.sub(club).toString(),
    );
    state.traded = true;
    save();
  }

  // 4. A departed member's order is cancelled by anyone.
  if (!state.departed) {
    const before = await balance(trader.publicKey);
    const bid = await multi.buildMultiTrade(
      program(trader),
      market,
      await multi.multiAccounts(p).multiOutcomeMarket.fetch(market),
      ...Object.values(await multi.readMultiBook(p, market)),
      trader.publicKey,
      1,
      "bid",
      new BN(100_000),
      new BN(3),
      fee,
      true,
      [],
      null,
      await membership(),
    );
    await send("trader bids 3 Beta at 0.10", bid.transaction.instructions, [
      trader,
    ]);
    await send(
      "trader leaves the club",
      [
        await clubs.leaveClubInstruction(
          program(trader),
          trader.publicKey,
          CLUB,
          false,
        ),
      ],
      [trader],
    );
    const left = await membership();
    const { rows } = await multi.readMultiBook(p, market);
    const order = rows.find(
      (r) =>
        r.account.owner.equals(trader.publicKey) && "open" in r.account.status,
    );
    assert.ok(shared.departedOrder(left, order.account));
    await refused(
      "a departed member can't split",
      [
        await cm.clubCompleteSetInstruction(
          program(trader),
          market,
          trader.publicKey,
          MINT,
          left,
          new BN(3),
          true,
        ),
      ],
      [trader],
      "NotClubMember|ClubMember|AccountNotInitialized",
    );
    await send("owner cancels the departed member's order", [
      await cm.clubCancelInstruction(
        p,
        owner.publicKey,
        market,
        MINT,
        left,
        order,
      ),
    ]);
    assert.equal(
      (await balance(trader.publicKey)).toString(),
      before.toString(),
      "the bid's funds are back",
    );
    state.departed = true;
    save();
  }

  // 5. Club fee share to the owner; book fees swept to the treasury.
  if (!state.feesOut) {
    const binding = await clubs
      .clubAccounts(p)
      .clubMarket.fetch(clubs.clubMarketPda(market));
    const ownerToken = getAssociatedTokenAddressSync(MINT, owner.publicKey);
    if (binding.accruedClubFees.isZero())
      report.steps.push({ step: "club fee share is 0 (no club fee config)" });
    else
      await send("owner withdraws the club fees", [
        await cm.clubFeesInstruction(
          p,
          owner.publicKey,
          CLUB,
          market,
          MINT,
          ownerToken,
          binding.accruedClubFees,
        ),
      ]);
    await send(
      "trader sweeps the book fees to the treasury",
      await sweep.sweepMultiOutcomeInstructions(
        program(trader),
        trader.publicKey,
        market,
        MINT,
      ),
      [trader],
    );
    state.feesOut = true;
    save();
  }

  // 6. An empty draft settles after its close.
  if (!state.draftSettled) {
    if (!state.draft) {
      state.draftCloseTs = Math.floor(Date.now() / 1000) + 90;
      state.draft = (
        await create(
          "empty draft",
          state.draftCloseTs,
          "Smoke test - empty club draft",
        )
      ).toBase58();
      report.emptyDraft = state.draft;
      save();
    }
    await waitUntil(state.draftCloseTs + 1, "the draft's close");
    const live = (await clubs.clubAccounts(p).club.fetch(CLUB)).liveMarkets;
    await send(
      "anyone settles the empty draft",
      [
        await cm.clubSettleInstruction(
          program(trader),
          trader.publicKey,
          CLUB,
          new PublicKey(state.draft),
        ),
      ],
      [trader],
    );
    assert.equal(
      (await clubs.clubAccounts(p).club.fetch(CLUB)).liveMarkets,
      live - 1,
    );
    state.draftSettled = true;
    save();
  }

  // 7. Close, then the club admin proposes Alpha.
  await waitUntil(state.closeTs + 1, "the market's close");
  const m7 = await multi.multiAccounts(p).multiOutcomeMarket.fetch(market);
  if (!m7.proposal) {
    if (!("closed" in m7.status))
      await send("close trading", [
        await cm.clubCloseTradingInstruction(p, owner.publicKey, market, CLUB),
      ]);
    await send("club admin proposes Alpha", [
      await cm.clubProposeInstruction(
        p,
        owner.publicKey,
        market,
        CLUB,
        { winner: [[0]] },
        "https://outcomia.xyz/smoke/club-multi-outcome",
        [...crypto.createHash("sha256").update("smoke evidence").digest()],
        false,
      ),
    ]);
  }
  console.log("run done; finish after the club dispute window (5 days).");
}

async function finish() {
  const market = new PublicKey(state.market);
  const m = await multi.multiAccounts(p).multiOutcomeMarket.fetch(market);
  if (!("resolved" in m.status))
    await send("finalize", [await cm.clubAdvanceInstruction(p, market, 2)]);
  const club = await membership();
  for (const kp of [owner, trader]) {
    const position = await multi
      .multiAccounts(p)
      .multiOutcomePosition.fetchNullable(
        multi.multiPositionPda(market, kp.publicKey),
      );
    if (position && position.free.some((v) => !v.isZero()))
      await send(
        `redeem ${kp === owner ? "owner" : "trader"}`,
        [
          await cm.clubRedeemInstruction(
            program(kp),
            market,
            kp.publicKey,
            MINT,
            club,
            position.free,
          ),
        ],
        [kp],
      );
  }
  await send("settle", [
    await cm.clubSettleInstruction(p, owner.publicKey, CLUB, market),
  ]);
  console.log("finish done");
}

await (stage === "run" ? run() : finish());
