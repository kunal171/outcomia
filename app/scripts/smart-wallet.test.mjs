// Check the browser's serialized proof against the Solana precompile format.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { test } from "node:test";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { loadTypeScript } from "./support/typescript.mjs";

const {
  compressedCredentialKey,
  deriveWallet,
  deriveFalconKey,
  falconMessage,
  passkeyProof,
  sessionPayload,
  tradeFundingPayload,
  setupPayload,
  walletChallenge,
  withdrawalPayload,
} = loadTypeScript(new URL("../lib/smart-wallet/proofs.ts", import.meta.url));

const program = new PublicKey("3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG");
const publicKey = (fill) => new PublicKey(Buffer.alloc(32, fill));
const hash = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const le64 = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
};

test("builds the challenge and exact secp256r1 instruction from an authenticator assertion", async () => {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = key.publicKey.export({ format: "der", type: "spki" });
  const compressed = await compressedCredentialKey(spki.toString("base64url"));
  const point = key.publicKey.export({ format: "jwk" });
  const y = Buffer.from(point.y, "base64url");
  assert.deepEqual(compressed, Buffer.concat([Buffer.from([2 | (y[31] & 1)]), Buffer.from(point.x, "base64url")]));

  const salt = Buffer.alloc(32, 17);
  const { wallet, authority, seed } = await deriveWallet(program, salt, compressed);
  assert.deepEqual(seed, hash(Buffer.from("outcomia-wallet/enrollment/v1"), salt, compressed));
  assert.ok(PublicKey.findProgramAddressSync([Buffer.from("wallet"), seed], program)[0].equals(wallet));
  assert.ok(PublicKey.findProgramAddressSync([Buffer.from("authority"), wallet.toBytes()], program)[0].equals(authority));
  const mint = publicKey(4), destination = publicKey(5), recipient = publicKey(6);
  const amount = 3_000_000n;
  const expiresAt = 1_975_000_060n;
  const payload = await withdrawalPayload(mint, destination, recipient, amount);
  assert.deepEqual(payload, hash(mint.toBytes(), destination.toBytes(), recipient.toBytes(), le64(amount)));

  const action = { program, wallet, nonce: 7n, expiresAt, action: 4, payload };
  const challenge = await walletChallenge(action);
  assert.deepEqual(challenge, hash(
    Buffer.from("outcomia-wallet/webauthn-p256/v1"), program.toBytes(), wallet.toBytes(),
    le64(7n), le64(expiresAt), Buffer.from([4]), payload,
  ));
  assert.notDeepEqual(await walletChallenge({ ...action, action: 7 }), challenge);
  assert.deepEqual(
    await falconMessage(publicKey(7), challenge),
    hash(Buffer.from("outcomia-wallet/falcon512/v1"), publicKey(7).toBytes(), challenge),
  );

  const clientData = Buffer.from(JSON.stringify({
    type: "webauthn.get", challenge: challenge.toString("base64url"),
    origin: "https://outcomia.xyz", crossOrigin: false,
  }));
  const authData = Buffer.concat([hash(Buffer.from("outcomia.xyz")), Buffer.from([5, 0, 0, 0, 0])]);
  const message = Buffer.concat([authData, hash(clientData)]);
  const response = {
    authenticatorData: authData.toString("base64url"),
    clientDataJSON: clientData.toString("base64url"),
    signature: sign("sha256", message, key.privateKey).toString("base64url"),
  };

  const { verification, approval } = await passkeyProof(compressed, expiresAt, response);
  assert.equal(approval.expiresAt, expiresAt);
  assert.deepEqual(approval.clientDataJson, clientData);
  assert.deepEqual(approval.authenticatorData, authData);
  assert.equal(verification.programId.toBase58(), "Secp256r1SigVerify1111111111111111111111111");
  assert.equal(verification.data.length, 182);
  assert.deepEqual(verification.data.subarray(16, 49), compressed);
  assert.deepEqual(verification.data.subarray(113), message);
  const compact = verification.data.subarray(49, 113);
  assert.ok(verify("sha256", message, { key: key.publicKey, dsaEncoding: "ieee-p1363" }, compact));
  assert.ok(BigInt(`0x${compact.subarray(32).toString("hex")}`) <=
    0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n);
  await assert.rejects(passkeyProof(compressed, expiresAt, { ...response, signature: "MAA" }), /DER/);
});

test("binds trade sessions and ordered setup accounts", async () => {
  const authority = publicKey(2), first = publicKey(3), last = publicKey(4);
  const payload = await sessionPayload(authority, 600n);
  assert.deepEqual(payload, hash(authority.toBytes(), le64(600n)));
  const account = (pubkey, isSigner = false) => ({ pubkey, isWritable: true, isSigner });
  const data = Buffer.from([4, 5, 6]);
  const initial = new TransactionInstruction({
    programId: program, keys: [account(authority, true), account(first), account(last)], data,
  });
  const expected = hash(hash(hash(data), first.toBytes()), last.toBytes());
  assert.deepEqual(await setupPayload(initial), expected);
  const swapped = new TransactionInstruction({
    programId: program, keys: [account(authority, true), account(last), account(first)], data,
  });
  assert.notDeepEqual(await setupPayload(swapped), expected);
});

test("binds a funding approval to the session and both ordered exchange instructions", async () => {
  const session = publicKey(10);
  const expires = 600n;
  const instruction = (amount) => new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: publicKey(2), isSigner: true, isWritable: true },
      { pubkey: publicKey(3), isSigner: false, isWritable: true },
    ],
    data: le64(amount),
  });
  const setup = instruction(0n), deposit = instruction(2_000_000n);
  const payload = await tradeFundingPayload(session, expires, [setup, deposit]);
  const initial = hash(session.toBytes(), le64(expires));
  const setupDigest = hash(hash(setup.data), publicKey(3).toBytes());
  const depositDigest = hash(hash(deposit.data), publicKey(3).toBytes());
  assert.deepEqual(payload, hash(hash(initial, setupDigest), depositDigest));
  assert.notDeepEqual(payload, await tradeFundingPayload(session, expires, [deposit, setup]));
  assert.notDeepEqual(payload, await tradeFundingPayload(session, expires, [setup, instruction(2_000_001n)]));
  assert.notDeepEqual(payload, await tradeFundingPayload(session, expires + 1n, [setup, deposit]));
});

test("builds Anchor instructions with the original exchange accounts and ordered proofs", async () => {
  const builders = loadTypeScript(new URL("../lib/smart-wallet/program.ts", import.meta.url));
  const client = builders.smartWalletProgram(new Connection("http://127.0.0.1:8899"), program);
  const wallet = publicKey(8), authority = publicKey(9), exchangeId = publicKey(10);
  const session = publicKey(11), payer = publicKey(12);
  const route = { wallet, authority, outcomiaProgram: exchangeId };
  const verification = new TransactionInstruction({ programId: publicKey(13), keys: [] });
  const proof = {
    verification,
    approval: { expiresAt: 180n, clientDataJson: Buffer.from("{}"), authenticatorData: Buffer.alloc(37) },
  };
  const enrollment = await builders.enrollmentInstructions(client, payer, wallet, Buffer.alloc(32), Buffer.alloc(33), proof);
  assert.equal(enrollment[0], verification);
  assert.equal(client.coder.instruction.decode(enrollment[1].data).name, "initializeWallet");
  const grant = await builders.sessionInstructions(client, wallet, session, 650n, proof);
  assert.equal(grant[0], verification);
  assert.equal(client.coder.instruction.decode(grant[1].data).data.expiresAt.toString(), "650");

  const revoke = await builders.revokeSessionInstructions(client, wallet, proof);
  assert.equal(client.coder.instruction.decode(revoke[1].data).name, "revokeTrades");

  const exchange = new TransactionInstruction({
    programId: exchangeId,
    keys: [
      { pubkey: authority, isWritable: true, isSigner: true },
      { pubkey: publicKey(14), isWritable: true, isSigner: false },
    ],
    data: Buffer.alloc(16, 72),
  });
  const setup = await builders.custodyInstructions(client, route, exchange, proof);
  assert.equal(setup[0], verification);
  assert.deepEqual(setup[1].keys.at(-1), exchange.keys[1]);
  assert.deepEqual(client.coder.instruction.decode(setup[1].data).data.data, exchange.data);
  const trade = await builders.tradeInstruction(client, route, session, exchange);
  assert.equal(trade.keys.filter((key) => key.isSigner)[0].pubkey.toBase58(), session.toBase58());
  assert.equal(client.coder.instruction.decode(trade.data).name, "executeTrade");
  assert.throws(() => builders.tradeInstruction(client, { ...route, authority: payer }, session, exchange),
    /does not belong/);

  const withdraw = await builders.withdrawalInstructions(client, {
    route, assetBalance: publicKey(14), mint: publicKey(15), walletToken: publicKey(16),
    destination: publicKey(17), vaultAuthority: publicKey(18), assetVault: publicKey(19),
    tokenProgram: publicKey(20),
  }, 1_000_000n, true, proof);
  assert.equal(withdraw[0], verification);
  const withdrawalData = client.coder.instruction.decode(withdraw[1].data).data;
  assert.equal(withdrawalData.amount.toString(), "1000000");
  assert.equal(withdrawalData.fromExchange, true);

  const wire = Buffer.alloc(897, 9);
  const { key, digest } = await deriveFalconKey(program, wire);
  const reg = await builders.falconKeyInstruction(client, payer, key, digest, wire);
  assert.equal(client.coder.instruction.decode(reg.data).name, "registerFalconKey");
  const selection = await builders.selectFalconInstructions(client, wallet, key, proof);
  assert.equal(client.coder.instruction.decode(selection[1].data).name, "selectFalconKey");
  const stage = await builders.falconApprovalInstructions(client, wallet, key, 5,
    key.toBytes(), 180n, Buffer.alloc(666));
  assert.equal(stage[0].programId.toBase58(), "ComputeBudget111111111111111111111111111111");
  assert.equal(client.coder.instruction.decode(stage[1].data).name, "stageFalconApproval");
  const enable = await builders.enableFalconInstructions(client, wallet, key, proof);
  assert.equal(client.coder.instruction.decode(enable[1].data).name, "enableFalcon");
});
