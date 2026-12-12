/** Browser regression for discoverable passkeys and explicit wallet linking.
 * Run against the opt-in app and indexer backed by an isolated test database.
 * The virtual authenticator and generated Solana wallet never use real funds.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PublicKey } = require("@solana/web3.js");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const origin = process.env.PASSKEY_TEST_ORIGIN ?? "http://localhost:3193";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(origin).hostname),
  "Passkey browser tests require an isolated local server");
const browser = await chromium.launch({
  executablePath: process.env.PASSKEY_TEST_EXECUTABLE,
  headless: true,
});

async function setup(withWallet) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error.message));
  page.on("console", (entry) => {
    if (entry.type() === "error") console.error(entry.text());
  });
  const devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const keys = generateKeyPairSync("ed25519");
  const wallet = {
    publicKey: new PublicKey(keys.publicKey.export({ type: "spki", format: "der" }).subarray(-32)),
    sign: (bytes) => sign(null, Buffer.from(bytes), keys.privateKey),
  };
  if (withWallet) {
    await page.exposeFunction("signTestWalletMessage", (bytes) =>
      [...wallet.sign(bytes)],
    );
    await page.addInitScript(({ address, publicKey }) => {
      const account = {
        address,
        publicKey: Uint8Array.from(publicKey),
        chains: ["solana:devnet"],
        features: ["solana:signMessage", "solana:signTransaction"],
      };
      const wallet = {
        version: "1.0.0",
        name: "Test Solana wallet",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains: account.chains,
        accounts: [account],
        features: {
          "standard:connect": { version: "1.0.0", async connect() { return { accounts: [account] }; } },
          "standard:disconnect": { version: "1.0.0", async disconnect() {} },
          "standard:events": { version: "1.0.0", on() { return () => {}; } },
          "solana:signMessage": {
            version: "1.0.0",
            async signMessage(...inputs) {
              return Promise.all(inputs.map(async (input) => ({
                signedMessage: input.message,
                signature: Uint8Array.from(await window.signTestWalletMessage([...input.message])),
              })));
            },
          },
          "solana:signTransaction": {
            version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
            async signTransaction() { throw new Error("This test cannot sign transactions"); },
          },
        },
      };
      const register = (api) => api.register(wallet);
      window.addEventListener("wallet-standard:app-ready", (event) => register(event.detail));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
    }, { address: wallet.publicKey.toBase58(), publicKey: [...wallet.publicKey.toBytes()] });
  }
  return { context, page, wallet };
}

async function profile(page) {
  const response = await page.request.get(origin + "/api/indexer/auth/me");
  assert.equal(response.status(), 200);
  return response.json();
}

try {
  const { page, context, wallet } = await setup(true);
  await page.goto(origin + "/sign-in/passkey");
  const smartWallet = process.env.SMART_WALLET_TEST_ENABLED === "true";
  const registrationOptions = smartWallet ? page.waitForResponse(
    (response) => response.url().endsWith("/auth/passkey/register/options") && response.ok(),
  ) : undefined;
  const enrollment = page.waitForResponse(
    (response) => response.url().endsWith("/auth/passkey/register") && response.ok(),
  );
  await page.getByRole("button", { name: "Create an account" }).click();
  try {
    await enrollment;
  } catch (error) {
    const alert = await page.getByRole("alert").allTextContents();
    throw new Error(`Registration failed: ${alert.join(" ")}`, { cause: error });
  }
  await page.getByRole("heading", { name: "Wallet access" }).waitFor();
  if (registrationOptions) {
    const body = await (await registrationOptions).json();
    assert.equal(body.options.publicKey.pubKeyCredParams[0].alg, -7); // ES256
    const panel = page.getByRole("region", { name: "Mobile wallet" });
    await panel.getByText("Your mobile wallet hasn’t been set up yet.").waitFor();
    const status = await page.request.get(origin + "/api/indexer/auth/smart-wallet");
    assert.equal(status.status(), 200);
    assert.deepEqual(await status.json(), { status: "not_enrolled" });
    assert.equal(status.headers()["cache-control"], "no-store");
  }
  const first = await profile(page);
  assert.equal(first.signedInWith, "passkey");
  assert.equal(first.hasPasskey, true);
  assert.equal(first.wallet, null);
  await page.reload();
  await page.getByText("Passkey added").waitFor();

  // Even a valid extension signature cannot link until the same passkey approves.
  const originHeaders = { Origin: origin };
  const challenge = await page.request.post(origin + "/api/indexer/auth/challenge", {
    headers: originHeaders,
    data: { wallet: wallet.publicKey.toBase58(), link_passkey_wallet: true },
  });
  assert.equal(challenge.status(), 200);
  const { nonce, message } = await challenge.json();
  const rejected = await page.request.post(origin + "/api/indexer/auth/solana/link", {
    headers: originHeaders,
    data: {
      wallet: wallet.publicKey.toBase58(), nonce,
      signature: wallet.sign(message).toString("base64"),
    },
  });
  assert.equal(rejected.status(), 401);

  await page.getByRole("button", { name: "Connect a browser wallet" }).click();
  await page.getByRole("button", { name: /Test Solana wallet/ }).click();
  const linkButton = page.getByRole("button", { name: "Link this browser wallet" });
  try {
    await linkButton.click({ timeout: 10000 });
  } catch (error) {
    console.error(await page.locator("body").innerText(), await page.evaluate(() => ({
      activeChain: sessionStorage.getItem("outcomia:active-chain"),
      picker: localStorage.getItem("walletName"),
    })));
    throw error;
  }
  await page.getByText(wallet.publicKey.toBase58(), { exact: true }).waitFor();
  const linked = await profile(page);
  assert.equal(linked.id, first.id);
  assert.equal(linked.wallet, wallet.publicKey.toBase58());

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("link", { name: "Continue with a passkey" }).click();
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await page.getByRole("heading", { name: "Wallet access" }).waitFor();
  await page.getByText(wallet.publicKey.toBase58(), { exact: true }).waitFor();
  assert.equal((await profile(page)).id, first.id);
  await context.close();

  const existing = await setup(true);
  await existing.page.goto(origin + "/wallet/access");
  await existing.page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await existing.page.getByRole("button", { name: /Test Solana wallet/ }).click();
  await existing.page.getByRole("button", { name: "Add a passkey" }).waitFor();
  const walletFirst = await profile(existing.page);
  assert.equal(walletFirst.wallet, existing.wallet.publicKey.toBase58());
  assert.equal(walletFirst.hasPasskey, false);
  await existing.page.getByRole("button", { name: "Add a passkey" }).click();
  await existing.page.getByText("Passkey added").waitFor();
  const enrolled = await profile(existing.page);
  assert.equal(enrolled.id, walletFirst.id);
  assert.equal(enrolled.wallet, walletFirst.wallet);
  assert.equal(enrolled.signedInWith, "passkey");
  await existing.context.close();
  console.log("PASS: browser passkey signup, wallet linking, passkey login, and wallet-first enrollment");
} finally {
  await browser.close();
}
