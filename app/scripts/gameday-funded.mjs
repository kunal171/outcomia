/** Operate funded fixtures with an explicit admin key and libpq connection.
 * Commands only submit transactions when invoked for that purpose. */
import { readFileSync } from "node:fs";
import { query as databaseQuery } from "./support/gameday/database.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomInt } from "node:crypto";
import { AnchorProvider, BN, Program, Wallet } from "@anchor-lang/core";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

const [command, id, ...args] = process.argv.slice(2);
if (
  ![
    "register",
    "watch",
    "tick",
    "archive-state",
    "draw",
    "propose",
    "settle",
    "refund",
    "sweep",
  ].includes(command) ||
  !id ||
  !/^[\w-]{1,64}$/.test(id)
) {
  console.error(
    "Usage: node scripts/gameday-funded.mjs <register|watch|tick|archive-state|draw|propose|settle|refund|sweep> fixture-id",
  );
  process.exit(1);
}
if (!process.env.GAMEDAY_OPERATOR_KEY || !process.env.SOLANA_RPC_URL)
  throw new Error("Set GAMEDAY_OPERATOR_KEY and SOLANA_RPC_URL explicitly.");

const idl = JSON.parse(
  readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const signer = Keypair.fromSecretKey(
  Uint8Array.from(
    JSON.parse(readFileSync(process.env.GAMEDAY_OPERATOR_KEY, "utf8")),
  ),
);
const provider = new AnchorProvider(
  new Connection(process.env.SOLANA_RPC_URL, "confirmed"),
  new Wallet(signer),
  {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  },
);
const program = new Program(idl, provider);
const pda = (seed, ...parts) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from(seed), ...parts],
    program.programId,
  )[0];
const hash = (input) => Array.from(createHash("sha256").update(input).digest());
const key = (address) => new PublicKey(address);
const fixtureId = hash(`outcomia:gameday:fixture:v1:${id}`);
const fixture = pda("gameday_fixture", Uint8Array.from(fixtureId));
const adminRecord = pda("admin", signer.publicKey.toBytes());
const matches = program.account.gameDayMatch;
const entries = program.account.gameDayEntry;
const balance = (owner, mint) =>
  pda("asset_balance", owner.toBytes(), mint.toBytes());

function query(sql, values = {}) {
  return databaseQuery(sql, { id, ...values });
}

const record = JSON.parse(
  query(`
  SELECT jsonb_build_object('kickoff',(extract(epoch FROM kickoff))::bigint,
    'starters',starters,'paidAddress',paid_address,'score',match_score)
  FROM gameday_fixtures WHERE id=:'id';
`) || "null",
);
if (!record) throw new Error("Register the fixture roster first.");
const rosterHash = hash(
  JSON.stringify([
    "outcomia:gameday:roster:v1",
    record.starters.map(({ id, name, number, position, club }) => [
      id,
      name,
      number,
      position,
      club,
    ]),
  ]),
);
const positions = ["GK", "DEF", "MID", "FWD"].map((position) =>
  record.starters.reduce(
    (mask, player, index) =>
      mask | (player.position === position ? 1 << index : 0),
    0,
  ),
);
const send = (ix, options) =>
  provider.sendAndConfirm(new Transaction().add(ix), [], options);

async function register() {
  const [fee, rulesUri, rulesFile] = args;
  if (!fee || !/^\d{1,4}$/.test(fee) || Number(fee) > 1000 || !rulesFile)
    throw new Error(
      "register requires fee basis points, the published rules URL and its local file.",
    );
  const uri = new URL(rulesUri);
  if (uri.protocol !== "https:" || uri.username || uri.password)
    throw new Error("Use a public HTTPS rules URL.");
  const rules = readFileSync(rulesFile);
  const response = await fetch(uri, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !rules.equals(Buffer.from(await response.arrayBuffer())))
    throw new Error("The published rules and local file differ.");
  const rulesHash = hash(rules);
  const clubRules = pda("club_rules_config");
  const { depositMint: mint } =
    await program.account.clubRulesConfig.fetch(clubRules);
  let known = await program.account.gameDayFixture.fetchNullable(
    fixture,
    "finalized",
  );
  if (!known) {
    if (
      query("SELECT count(*) FROM gameday_teams WHERE fixture=:'id';") !== "0"
    )
      throw new Error("This fixture already has entries.");
    await send(
      await program.methods
        .registerGameDayFixture(
          fixtureId,
          new BN(record.kickoff),
          rosterHash,
          positions,
          rulesHash,
          Number(fee),
        )
        .accountsPartial({
          admin: signer.publicKey,
          adminRecord,
          clubRules,
          mint,
          fixture,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
      { commitment: "finalized", preflightCommitment: "confirmed" },
    );
    known = await program.account.gameDayFixture.fetch(fixture, "finalized");
  }
  if (
    !known.operator.equals(signer.publicKey) ||
    !known.mint.equals(mint) ||
    known.kickoff.toNumber() !== record.kickoff ||
    known.winnerFeeBps !== Number(fee) ||
    !Buffer.from(known.rosterHash).equals(Buffer.from(rosterHash)) ||
    !known.positions.every((mask, index) => mask === positions[index]) ||
    !Buffer.from(known.rulesHash).equals(Buffer.from(rulesHash))
  )
    throw new Error("The existing on-chain fixture terms do not match.");
  const updated = query(
    `
    BEGIN;
    SELECT id FROM gameday_fixtures WHERE id=:'id' FOR UPDATE;
    UPDATE gameday_fixtures SET paid_address=:'address',paid_rules_uri=:'uri',entries_pending=false
      WHERE id=:'id' AND (
        (paid_address=:'address' AND paid_rules_uri=:'uri')
        OR (paid_address IS NULL AND NOT EXISTS (SELECT 1 FROM gameday_teams WHERE fixture=:'id')))
      RETURNING paid_address;
    COMMIT;
  `,
    { address: fixture.toBase58(), uri: uri.href },
  )
    .split("\n")
    .at(-1);
  if (updated !== fixture.toBase58())
    throw new Error("Could not attach the fixture to the paid board.");
  console.log(fixture.toBase58());
}

async function funded() {
  if (record.paidAddress !== fixture.toBase58())
    throw new Error("Fixture is not registered for paid entry.");
  const known = await program.account.gameDayFixture.fetch(fixture);
  if (
    !Buffer.from(known.rosterHash).equals(Buffer.from(rosterHash)) ||
    known.kickoff.toNumber() !== record.kickoff
  )
    throw new Error("The published fixture and on-chain terms differ.");
  return known;
}

async function accountsFor(account) {
  // The fixture is the first field of both paid account types.
  return account.all([{ memcmp: { offset: 8, bytes: fixture.toBase58() } }]);
}

async function draw(f) {
  if (!f.operator.equals(signer.publicKey))
    throw new Error("Draw needs the fixture operator.");
  const now = Date.now() / 1000;
  if (now < record.kickoff || now >= record.kickoff + 15 * 60)
    throw new Error("Outside the kickoff draw window.");
  // A finalized wallet entry can reach the chain before the website has
  // published its metadata. Its on-chain opt-in is sufficient for the draw.
  const waiting = (await accountsFor(entries)).filter(
    ({ account }) => account.autoMatch && !account.refunded && !account.matchup,
  );
  for (const tier of ["ten", "fifty", "hundred"]) {
    const pool = waiting.filter(({ account }) => tier in account.tier);
    // Uniform shuffle in an operator-run draw. The contract checks tier and
    // consent, and refuses a duplicate even if two workers overlap.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (let i = 1; i < pool.length; i += 2) {
      const left = pool[i - 1].publicKey,
        right = pool[i].publicKey;
      const matchup = pda("gameday_match", left.toBytes(), right.toBytes());
      await send(
        await program.methods
          .pairGameDay()
          .accountsPartial({
            caller: signer.publicKey,
            fixture,
            left,
            right,
            matchup,
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
      );
      console.log(`Paired ${matchup.toBase58()}`);
    }
  }
}

async function propose() {
  const [evidenceUri, evidenceFile] = args;
  const score = record.score;
  if (!score || !["final", "void"].includes(score.state) || !evidenceFile)
    throw new Error(
      "Publish the final stats before proposing. Provide an evidence URL and local file.",
    );
  const bytes = readFileSync(evidenceFile);
  const proof = JSON.parse(bytes);
  if (
    proof.fixture !== id ||
    query(
      "SELECT (match_score=:'score'::jsonb)::text FROM gameday_fixtures WHERE id=:'id';",
      { score: JSON.stringify(proof.score) },
    ) !== "true"
  )
    throw new Error(
      "Evidence needs the fixture ID and the published score snapshot.",
    );
  const uri = new URL(evidenceUri);
  if (uri.protocol !== "https:" || uri.username || uri.password)
    throw new Error("Use public HTTPS evidence.");
  const response = await fetch(uri, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !bytes.equals(Buffer.from(await response.arrayBuffer())))
    throw new Error("Published evidence differs.");
  for (const { publicKey: matchup, account: match } of await accountsFor(
    matches,
  )) {
    if (match.finalOutcome) continue;
    const [left, right] = await Promise.all([
      entries.fetch(match.left),
      entries.fetch(match.right),
    ]);
    const points = (entry) =>
      record.starters.reduce((total, player, index) => {
        if (!(entry.lineup & (1 << index))) return total;
        const value = score.points[player.id];
        if (!Number.isSafeInteger(value))
          throw new Error("Missing player points.");
        return total + value * (entry.captain === index ? 2 : 1);
      }, 0);
    const diff = score.state === "void" ? 0 : points(left) - points(right);
    const outcome = diff === 0 ? "invalid" : diff > 0 ? "yes" : "no";
    const digest = hash(bytes);
    if (
      match.proposal &&
      outcome in match.proposal.outcome &&
      Buffer.from(digest).equals(Buffer.from(match.proposal.evidenceHash))
    )
      continue;
    await send(
      await program.methods
        .proposeGameDay({ [outcome]: {} }, uri.href, digest)
        .accountsPartial({ resolver: signer.publicKey, adminRecord, matchup })
        .instruction(),
    );
    console.log(`Proposed ${outcome} for ${matchup.toBase58()}`);
  }
}

async function settle(f) {
  const now = Date.now() / 1000;
  for (const { publicKey: matchup, account: match } of await accountsFor(
    matches,
  )) {
    if (
      match.finalOutcome ||
      now <
        (match.proposal
          ? match.proposal.proposedAt.toNumber() + 900
          : record.kickoff + 604800)
    )
      continue;
    const [left, right] = await Promise.all([
      entries.fetch(match.left),
      entries.fetch(match.right),
    ]);
    await send(
      await program.methods
        .settleGameDay()
        .accountsPartial({
          fixture,
          matchup,
          left: match.left,
          right: match.right,
          leftBalance: balance(left.owner, f.mint),
          rightBalance: balance(right.owner, f.mint),
        })
        .instruction(),
    );
    console.log(`Settled ${matchup.toBase58()}`);
  }
}

async function refund(f) {
  const now = Date.now() / 1000;
  for (const { publicKey: entry, account } of await accountsFor(entries)) {
    if (
      account.refunded ||
      account.matchup ||
      now < record.kickoff + (account.autoMatch ? 900 : 0)
    )
      continue;
    await send(
      await program.methods
        .refundGameDayEntry()
        .accountsPartial({
          caller: signer.publicKey,
          owner: account.owner,
          fixture,
          entry,
          assetBalance: balance(account.owner, f.mint),
        })
        .instruction(),
    );
    console.log(`Refunded ${entry.toBase58()}`);
  }
}

async function sweep(f) {
  const disputeConfig = pda("dispute_config");
  const { treasury } = await program.account.disputeConfig.fetch(disputeConfig);
  const destination = getAssociatedTokenAddressSync(f.mint, treasury, true);
  const assetVault = pda("asset_vault", f.mint.toBytes());
  const vaultAuthority = pda("asset_authority", f.mint.toBytes());
  for (const { publicKey: matchup, account } of await accountsFor(matches)) {
    if (account.accruedFee.isZero()) continue;
    await send(
      await program.methods
        .sweepGameDayFees()
        .accountsPartial({
          disputeConfig,
          fixture,
          matchup,
          mint: f.mint,
          destination,
          assetVault,
          vaultAuthority,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
    );
    console.log(`Swept ${matchup.toBase58()}`);
  }
}

/** Take one pass through the existing chain draw and payout instructions. */
async function tick(f) {
  if (!f.operator.equals(signer.publicKey))
    throw new Error("The watcher needs the fixture operator.");
  const now = Date.now() / 1000;
  if (now < record.kickoff) return false;
  if (now < record.kickoff + 900) await draw(f);
  await refund(f);
  await settle(f);
  if (now < record.kickoff + 900) return false;
  return !(await accountsFor(matches)).some(
    ({ account }) => !account.finalOutcome,
  );
}

async function watch(f) {
  if (!f.operator.equals(signer.publicKey))
    throw new Error("The watcher needs the fixture operator.");
  while (true) {
    try {
      if (await tick(f)) return;
    } catch (error) {
      console.error(`GameDay worker will retry: ${error.message}`);
    }
    await delay(10000);
  }
}

/** Read entries and matches in one finalized RPC snapshot. Paid entries and
 * their lineup commitments survive refund, and can be archived after a restart. */
async function archiveState() {
  const connection = provider.connection;
  const slot = await connection.getSlot("finalized");
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null || blockTime < record.kickoff) {
    console.log("null");
    return;
  }
  const accounts = await connection.getProgramAccounts(program.programId, {
    commitment: "finalized",
    minContextSlot: slot,
    withContext: true,
    filters: [{ memcmp: { offset: 8, bytes: fixture.toBase58() } }],
  });
  const entryType = program.idl.accounts.find(
    ({ name }) => name === "gameDayEntry",
  );
  const matchType = program.idl.accounts.find(
    ({ name }) => name === "gameDayMatch",
  );
  const state = {
    slot: accounts.context.slot,
    blockTime,
    entries: [],
    matches: [],
  };
  for (const {
    pubkey,
    account: { data },
  } of accounts.value) {
    const hasType = ({ discriminator }) =>
      data.subarray(0, 8).equals(Buffer.from(discriminator));
    const address = pubkey.toBase58();
    if (hasType(entryType)) {
      const entry = program.coder.accounts.decode(entryType.name, data);
      state.entries.push({
        address,
        tier: Object.keys(entry.tier)[0],
        commitment: Buffer.from(entry.lineupHash).toString("hex"),
        mask: entry.lineup,
        captainSlot: entry.captain,
        autoMatch: entry.autoMatch,
        refunded: entry.refunded,
        matchup: entry.matchup?.toBase58() ?? null,
      });
    } else if (hasType(matchType)) {
      const match = program.coder.accounts.decode(matchType.name, data);
      state.matches.push({
        address,
        tier: Object.keys(match.tier)[0],
        left: match.left.toBase58(),
        right: match.right.toBase58(),
        outcome: match.finalOutcome && Object.keys(match.finalOutcome)[0],
        evidence: match.proposal && {
          uri: match.proposal.evidenceUri,
          sha256: Buffer.from(match.proposal.evidenceHash).toString("hex"),
        },
      });
    }
  }
  console.log(JSON.stringify(state));
}

if (command === "register") await register();
else if (command === "archive-state") {
  await funded();
  await archiveState();
} else if (
  await { watch, tick, draw, propose, settle, refund, sweep }[command](
    await funded(),
  )
)
  console.log("complete");
