import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";

const P256_VERIFY = new PublicKey("Secp256r1SigVerify1111111111111111111111111");
const P256_N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const P256_HALF_N = P256_N / BigInt(2);
const DOMAIN = Buffer.from("outcomia-wallet/webauthn-p256/v1");
const RP_ID = "outcomia.xyz";

export function fromBase64url(value: string) {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

export function toBase64url(value: Buffer) {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeInt(value: bigint, signed = false) {
  const bytes = Buffer.alloc(8);
  if (signed) bytes.writeBigInt64LE(value);
  else bytes.writeBigUInt64LE(value);
  return bytes;
}

async function sha256(...parts: Uint8Array[]) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.concat(parts)));
}

/** Derives the config and market owner addresses from a credential and saved salt. */
export async function deriveWallet(program: PublicKey, salt: Uint8Array, key: Uint8Array) {
  if (salt.length !== 32 || key.length !== 33) throw new Error("Invalid enrollment inputs");
  const seed = await sha256(Buffer.from("outcomia-wallet/enrollment/v1"), salt, key);
  const [wallet] = PublicKey.findProgramAddressSync([Buffer.from("wallet"), seed], program);
  const [authority] = PublicKey.findProgramAddressSync([Buffer.from("authority"), wallet.toBuffer()], program);
  return { seed, wallet, authority };
}

export type Action = {
  program: PublicKey;
  wallet: PublicKey;
  nonce: bigint;
  expiresAt: bigint;
  action: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  payload: Uint8Array;
};

/** Constructs the 32-byte challenge used by both signers for the same action. */
export async function walletChallenge({ program, wallet, nonce, expiresAt, action, payload }: Action) {
  if (payload.length !== 32) throw new Error("Expected a 32-byte payload");
  return sha256(DOMAIN, program.toBytes(), wallet.toBytes(), encodeInt(nonce), encodeInt(expiresAt, true),
    Buffer.from([action]), payload);
}

export function sessionPayload(session: PublicKey, expiresAt: bigint) {
  return sha256(session.toBytes(), encodeInt(expiresAt, true));
}

/** Binds the trading key and expiry to every collateral instruction in order. */
export async function tradeFundingPayload(
  session: PublicKey,
  expiresAt: bigint,
  instructions: TransactionInstruction[],
) {
  let payload = await sessionPayload(session, expiresAt);
  for (const instruction of instructions) {
    payload = await sha256(payload, await setupPayload(instruction));
  }
  return payload;
}

export function withdrawalPayload(mint: PublicKey, destination: PublicKey, owner: PublicKey, amount: bigint) {
  return sha256(mint.toBytes(), destination.toBytes(), owner.toBytes(), encodeInt(amount));
}

export async function setupPayload(instruction: TransactionInstruction) {
  let digest = await sha256(instruction.data);
  for (const account of instruction.keys.slice(1)) {
    digest = await sha256(digest, account.pubkey.toBytes());
  }
  return digest;
}

/** Key registration uses the hash of the canonical 897-byte public key. */
export async function deriveFalconKey(program: PublicKey, wire: Uint8Array) {
  if (wire.length !== 897) throw new Error("Invalid Falcon public key length");
  const digest = await sha256(wire);
  const [key] = PublicKey.findProgramAddressSync([Buffer.from("falcon-key"), digest], program);
  return { key, digest };
}

export function falconMessage(key: PublicKey, challenge: Uint8Array) {
  if (challenge.length !== 32) throw new Error("Invalid Falcon challenge");
  return sha256(Buffer.from("outcomia-wallet/falcon512/v1"), key.toBytes(), challenge);
}

/** Imports a browser-reported SPKI key and exports the compressed P-256 point. */
export async function compressedCredentialKey(spki: string) {
  const key = await crypto.subtle.importKey("spki", fromBase64url(spki),
    { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return Buffer.concat([Buffer.from([2 | (point[64] & 1)]), point.subarray(1, 33)]);
}

/** Parses the two short-form DER integers and normalizes s for Solana's precompile. */
function compactSignature(der: Buffer) {
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) {
    throw new Error("Invalid P-256 DER signature");
  }
  let offset = 2;
  function integer() {
    if (der[offset++] !== 2) throw new Error("Expected a DER integer");
    const length = der[offset++];
    const bytes = der.subarray(offset, offset + length);
    offset += length;
    if (
      !length || length > 33 || bytes.length !== length || bytes[0] >= 128 ||
      (length > 1 && bytes[0] === 0 && bytes[1] < 128)
    ) throw new Error("Invalid DER integer");

    const value = BigInt(`0x${bytes.toString("hex")}`);
    if (value === BigInt(0) || value >= P256_N) throw new Error("P-256 integer out of range");
    return value;
  }
  const r = integer();
  const s = integer();
  if (offset !== der.length) throw new Error("Trailing DER data");
  const field = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex");
  return Buffer.concat([field(r), field(s > P256_HALF_N ? P256_N - s : s)]);
}

/** Encodes the exact precompile proof and the assertion fields consumed by Anchor. */
export async function passkeyProof(
  key: Uint8Array,
  expiresAt: bigint,
  response: AuthenticationResponseJSON["response"],
) {
  const clientDataJson = fromBase64url(response.clientDataJSON);
  const authenticatorData = fromBase64url(response.authenticatorData);
  if (key.length !== 33 || clientDataJson.length > 384 || authenticatorData.length !== 37) {
    throw new Error("This passkey assertion format is unsupported");
  }
  const signature = compactSignature(fromBase64url(response.signature));
  const message = Buffer.concat([authenticatorData, await sha256(clientDataJson)]);
  // One local signature. Offsets point to key at 16, signature at 49 and message at 113.
  const header = Buffer.from([1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255]);
  return {
    verification: new TransactionInstruction({
      programId: P256_VERIFY,
      keys: [],
      data: Buffer.concat([header, key, signature, message]),
    }),
    approval: { expiresAt, clientDataJson, authenticatorData },
    signature,
  };
}

/** Asks the browser to use the spending credential for the exact on-chain action. */
export async function requestWalletApproval(credentialId: string, key: Uint8Array, action: Action) {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const challenge = await walletChallenge(action);
  const assertion = await startAuthentication({
    optionsJSON: {
      challenge: toBase64url(challenge),
      rpId: RP_ID,
      userVerification: "required",
      allowCredentials: [{ id: credentialId, type: "public-key" }],
      timeout: 90_000,
    },
  });
  return passkeyProof(key, action.expiresAt, assertion.response);
}
