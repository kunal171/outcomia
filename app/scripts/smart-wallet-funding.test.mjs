import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  AccountLayout, ASSOCIATED_TOKEN_PROGRAM_ID, decodeTransferCheckedInstruction,
  getAssociatedTokenAddressSync, MintLayout, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { loadTypeScript } from "./support/typescript.mjs";

const { readMobileFunding, buildMobileFundingTransfer } = loadTypeScript(
  new URL("../lib/smart-wallet/funding.ts", import.meta.url),
);

const mint = new PublicKey("FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd");
const owner = PublicKey.findProgramAddressSync([Buffer.from("funding-test")], mint)[0];
const sender = Keypair.generate().publicKey;
const source = Keypair.generate().publicKey;
const receive = getAssociatedTokenAddressSync(mint, owner, true);

function state(amount, authority = owner, tokenMint = mint, status = 1) {
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({
    mint: tokenMint, owner: authority, amount, delegateOption: 0, delegate: PublicKey.default,
    state: status, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n,
    closeAuthorityOption: 0, closeAuthority: PublicKey.default,
  }, data);
  return { data, owner: TOKEN_PROGRAM_ID, executable: false, lamports: 0 };
}

const mintData = Buffer.alloc(MintLayout.span);
MintLayout.encode({
  mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 20_000_000n,
  decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default,
}, mintData);
function rpc(account, asset = mint, info = {
  owner: sender.toBase58(), mint: asset.toBase58(), state: "initialized",
  tokenAmount: { amount: "20000000", decimals: 6 },
}) {
  return {
    async getMultipleAccountsInfo(keys, commitment) {
      assert.deepEqual(Array.from(keys, String), [asset, getAssociatedTokenAddressSync(asset, owner, true)].map(String));
      assert.equal(commitment, "confirmed");
      return [{ data: mintData, owner: TOKEN_PROGRAM_ID, executable: false, lamports: 0 }, account];
    },
    async getParsedTokenAccountsByOwner(owner, filter) {
      assert.ok(owner.equals(sender));
      assert.ok(filter.mint.equals(asset));
      return { value: [{ pubkey: source, account: { owner: TOKEN_PROGRAM_ID, data: { parsed: { info } } } }] };
    },
  };
}

test("verifies the PDA token account and preserves exact raw balances", async () => {
  const large = 9_007_199_254_740_993n;
  const result = await readMobileFunding(rpc(state(large)), owner);
  assert.ok(result.address.equals(receive));
  assert.equal(result.amount, large);
  assert.equal(result.status, "ready");
  assert.equal((await readMobileFunding(rpc(null), owner)).status, "missing");
  assert.equal((await readMobileFunding(rpc(state(0n, owner, mint, 2)), owner)).status, "frozen");
  await assert.rejects(readMobileFunding(rpc(state(0n, sender)), owner), /verified/);
  await assert.rejects(readMobileFunding(rpc(state(0n, owner, sender)), owner), /verified/);
});

test("funds the canonical receive account with one sender-signed checked transfer", async () => {
  const tx = await buildMobileFundingTransfer(rpc(null), sender, owner, "3.012345");
  const [create, transfer] = tx.instructions;
  assert.equal(tx.instructions.length, 2);
  assert.ok(create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID));
  assert.deepEqual([...create.data], [1]);
  assert.ok(create.keys[0].pubkey.equals(sender) && create.keys[0].isSigner);
  assert.ok(create.keys[1].pubkey.equals(receive));
  assert.ok(create.keys[2].pubkey.equals(owner) && !create.keys[2].isSigner);
  const checked = decodeTransferCheckedInstruction(transfer);
  assert.ok(checked.keys.source.pubkey.equals(source));
  assert.ok(checked.keys.destination.pubkey.equals(receive));
  assert.deepEqual({ ...checked.data }, { instruction: 12, decimals: 6, amount: 3_012_345n });
  await assert.rejects(buildMobileFundingTransfer(rpc(null), sender, owner, "0.0000001"), /decimal places/);
  await assert.rejects(buildMobileFundingTransfer(rpc(null), sender, owner, "21"), /enough funds/);
  await assert.rejects(buildMobileFundingTransfer(rpc(state(0n, owner, mint, 2)), sender, owner, "1"), /frozen/);
});

test("Devnet USDC uses a distinct receive account and checked transfer", async () => {
  const asset = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
  const tx = await buildMobileFundingTransfer(rpc(null, asset), sender, owner, "1", String(asset));
  const { keys } = decodeTransferCheckedInstruction(tx.instructions[1]);
  assert.ok(keys.mint.pubkey.equals(asset));
  assert.ok(keys.destination.pubkey.equals(getAssociatedTokenAddressSync(asset, owner, true)));
  assert.ok(!keys.destination.pubkey.equals(receive));
  await assert.rejects(readMobileFunding(rpc(state(1n), asset), owner, String(asset)), /verified/);
  await assert.rejects(readMobileFunding(rpc(null), owner, String(sender)), /Unsupported/);
});

test("manual and inline deposits bind the selected mint and wallet token account", async () => {
  const { BN } = await import("@anchor-lang/core");
  const { getOutcomiaReadProgram } = loadTypeScript(new URL("../lib/outcomia.ts", import.meta.url));
  const { collateralInstruction } = loadTypeScript(new URL("../lib/smart-wallet/collateral.ts", import.meta.url));
  const { setupPayload } = loadTypeScript(new URL("../lib/smart-wallet/proofs.ts", import.meta.url));
  const program = getOutcomiaReadProgram({});
  const approvals = new Set();
  for (const asset of [mint, new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU")]) {
    for (const amount of [undefined, new BN(123)]) {
      const ix = await collateralInstruction(program, owner, String(asset), amount);
      assert.ok(ix.keys[0].pubkey.equals(owner));
      assert.ok(ix.keys[1].pubkey.equals(asset));
      if (amount) {
        assert.ok(ix.keys[3].pubkey.equals(getAssociatedTokenAddressSync(asset, owner, true)));
        assert.equal(ix.data.readBigUInt64LE(8), 123n);
      }
      approvals.add(Buffer.from(await setupPayload(ix)).toString("hex"));
    }
  }
  assert.equal(approvals.size, 4);
});
