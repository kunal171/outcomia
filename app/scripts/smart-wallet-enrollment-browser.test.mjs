import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");

const host = process.env.PASSKEY_TEST_ORIGIN ?? "http://localhost:3195";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(host).hostname),
  "Wallet enrollment browser tests require an isolated local server");
const browser = await chromium.launch({
  executablePath: process.env.PASSKEY_TEST_EXECUTABLE,
  headless: true,
});
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  // Only the UI is under test. Return a fixed authenticator response and
  // control the indexer results to exercise the pending and finalized states.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.credentials, "get", { value: async () => ({
      id: "AQ", rawId: Uint8Array.of(1).buffer, type: "public-key",
      response: {
        clientDataJSON: new TextEncoder().encode("{}").buffer,
        authenticatorData: new Uint8Array(37).buffer,
        signature: Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1).buffer, userHandle: null,
      },
      getClientExtensionResults: () => ({}),
    }) });
  });
  const authority = "HWEAWh1TeSWjFTueD1JBDTR7NeamRuL35o8rcu5Y6aSc";
  let signedIn = false, requested = false, submitted = false, checked = 0;
  await page.route("**/api/indexer/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/auth/")[1];
    let body;
    if (path === "me") {
      body = signedIn ? { id: "test-user", wallet: null, parties: [], hasPasskey: true, signedInWith: "passkey" } : null;
    } else if (path === "smart-wallet") {
      body = !submitted ? { status: "enrollment_available" } : ++checked >= 2 ?
        { status: "ready", authority, falconEnabled: false } : { status: "pending" };
    } else if (path === "smart-wallet/collateral") {
      body = { mint: new URL(route.request().url()).searchParams.get("mint"), initialized: false, nonce: "1", freeAtoms: "0", lockedAtoms: "0", walletAtoms: "0",
        hybrid: false, sponsorEnabled: false, pending: false };
    } else if (path === "smart-wallet/enroll/options") {
      requested = true;
      body = {
        program: "3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG",
        wallet: authority, credentialId: "AQ", compressedKey: Buffer.alloc(33, 2).toString("base64url"),
        payload: Buffer.alloc(32).toString("base64url"), expiresAt: 1796999910,
      };
    } else if (path === "smart-wallet/enroll") {
      const approval = route.request().postDataJSON();
      assert.equal(approval.expiresAt, 1796999910);
      assert.equal(Buffer.from(approval.signature, "base64url").length, 64);
      assert.deepEqual(Object.keys(approval).sort(),
        ["authenticatorData", "clientDataJson", "expiresAt", "signature"]);
      submitted = true;
      body = { status: "pending" };
    } else throw new Error("Unexpected path " + path);
    await route.fulfill({ json: body });
  });
  await page.goto(host + "/app");
  await page.getByRole("main").getByRole("link", { name: "Continue with a passkey" }).waitFor();
  signedIn = true;
  const devnetMint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
  await page.goto(host + "/wallet/access?mint=" + devnetMint);
  const panel = page.getByRole("region", { name: "Mobile wallet" });
  // A signed-in user can enter before enrolling a PDA or connecting an extension.
  const enter = page.getByRole("link", { name: "Enter app", exact: true });
  await enter.waitFor();
  assert.equal(await enter.getAttribute("href"), "/predictions");
  await panel.getByRole("button", { name: "Create mobile wallet" }).click();
  await panel.getByText("Waiting for Solana to finalize your wallet…").waitFor();
  await panel.getByText(authority, { exact: true }).waitFor();
  assert.ok(requested && submitted);
  const selector = panel.getByRole("combobox", { name: "Collateral token" });
  assert.equal(await selector.inputValue(), devnetMint);
  await panel.getByRole("heading", { name: "Receive Devnet USDC" }).waitFor();
  await selector.selectOption({ label: "outcomia-tUSDC" });
  await panel.getByRole("heading", { name: "Receive outcomia-tUSDC" }).waitFor();
  await enter.click();
  await page.waitForURL("**/predictions");
  await page.getByRole("link", { name: "Passkey settings", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Connect wallet", exact: true }).count(), 0);

  await page.goto(host + "/app");
  await page.waitForURL("**/predictions");
  console.log("PASS: Passkey users can enter predictions, resume from the app entry, and enroll a mobile wallet.");
} finally {
  await browser.close();
}
