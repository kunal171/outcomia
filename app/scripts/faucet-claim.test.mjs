// Faucet claims (issue #133): only the wallet's owner can claim, for this
// site, recently, for the tokens named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const { PublicKey } = require("@solana/web3.js");
const c = loadTypeScript(new URL("../lib/faucet-claim.ts", import.meta.url));
const s = loadTypeScript(new URL("../lib/faucet-claim-server.ts", import.meta.url));

const NOW = Date.UTC(2026, 11, 3, 12);
const HOST = "outcomia.xyz";
function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { address: new PublicKey(raw).toBase58(), privateKey };
}
function claim(w, over = {}) {
  const c0 = { wallet: w.address, asset: "test-usdc", host: HOST, issuedAt: NOW, ...over };
  const signed = { ...c0, ...(over.signAs ?? {}) };
  const message = c.faucetClaimMessage(signed);
  return {
    wallet: c0.wallet,
    asset: c0.asset,
    issuedAt: c0.issuedAt,
    signature: sign(null, Buffer.from(message), (over.signer ?? w).privateKey).toString("base64"),
  };
}
const ok = (r) => !("error" in r);

test("the owner's signed claim is accepted", () => {
  const w = wallet();
  const r = s.verifyFaucetClaim(claim(w), HOST, NOW + 60_000);
  assert.ok(ok(r));
  assert.equal(r.wallet.toBase58(), w.address);
  assert.equal(r.asset, "test-usdc");
  // Anything other than test-usdc is the tBTC/tUSDT pair.
  const pair = s.verifyFaucetClaim(claim(w, { asset: "test-pair" }), HOST, NOW);
  assert.equal(pair.asset, "test-pair");
});

test("someone else can't claim for a wallet", () => {
  const victim = wallet();
  const stranger = wallet();
  // Signed by the stranger, naming the victim's wallet.
  assert.ok(!ok(s.verifyFaucetClaim(claim(victim, { signer: stranger }), HOST, NOW)));
  // No signature at all, as before this change.
  assert.ok(!ok(s.verifyFaucetClaim({ wallet: victim.address, asset: "test-usdc" }, HOST, NOW)));
});

test("a signature only works for its site, time and tokens", () => {
  const w = wallet();
  // Signed for another site.
  assert.ok(!ok(s.verifyFaucetClaim(claim(w, { signAs: { host: "evil.example" } }), HOST, NOW)));
  // Too old or too far ahead.
  assert.ok(!ok(s.verifyFaucetClaim(claim(w), HOST, NOW + c.CLAIM_MAX_AGE_MS + 1)));
  assert.ok(!ok(s.verifyFaucetClaim(claim(w), HOST, NOW - c.CLAIM_MAX_AGE_MS - 1)));
  // Signed for the pair, sent as test-usdc.
  assert.ok(!ok(s.verifyFaucetClaim(claim(w, { signAs: { asset: "test-pair" } }), HOST, NOW)));
});

test("malformed claims are refused without throwing", () => {
  const w = wallet();
  for (const body of [
    null,
    "text",
    { wallet: "not-a-key", issuedAt: NOW, signature: "AA==" },
    { ...claim(w), issuedAt: "soon" },
    { ...claim(w), signature: "short" },
    { ...claim(w), signature: "A".repeat(500) },
  ])
    assert.ok(!ok(s.verifyFaucetClaim(body, HOST, NOW)), JSON.stringify(body)?.slice(0, 60));
});
