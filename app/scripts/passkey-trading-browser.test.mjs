/** Local browser regression for trading approval expiry. Enable the indexer,
 * shared balances, smart wallets and passkeys. No orders or real RPC calls. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const origin = process.env.PASSKEY_TEST_ORIGIN ?? "http://127.0.0.1:3193";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
const address = "4j3fKSLkUeAvvZYMrwn3qTAB53hcdQURBQYxYKKgyhib";
const fixture = JSON.parse(readFileSync(new URL(
  "../../services/indexer/tests/fixtures/account-wire.json", import.meta.url
))).find((row) => row.name === "PredictionMarket");
const data = {
  ...fixture.expected, status: { open: {} }, closeTs: String(Math.floor(Date.now() / 1000) + 86400),
  collateralMint: "FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd",
  payoutPerContract: "1000000", priceTick: "10000", resolutionDelaySeconds: "300",
};
const user = { id: "fixture", wallet: null, parties: [], signedInWith: "passkey", hasPasskey: true };
const status = {
  authority: data.authority, wallet: data.authority, hybrid: false, pending: false,
  sponsorEnabled: true, session: address, chainTime: 100, sessionExpiresAt: 102,
};
const browser = await chromium.launch({ executablePath: process.env.PASSKEY_TEST_EXECUTABLE });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let response = 200;
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const reply = (json) => route.fulfill({ json });
    if (url.pathname.startsWith("/api/indexer/auth/")) {
      assert.equal(req.method(), "GET", "recovery must never initiate approval or an order");
      if (url.pathname.endsWith("/me")) return reply(user);
      if (url.pathname.endsWith("/smart-wallet/trading"))
        return response === 200 ? reply(status) : route.fulfill({ status: response, json: {} });
    }
    if (url.pathname === "/api/indexer/graphql") {
      const { query, variables } = req.postDataJSON();
      if (query.includes("query GetAccount("))
        return reply({ data: { account: variables.address === address ?
          { accountType: "PredictionMarket", address, data } : null } });
      if (query.includes("GetRawAccounts"))
        return reply({ data: { rawAccounts: variables.keys.map(() => null) } });
      if (query.includes("GetSharedBookSnapshot"))
        return reply({ data: { sharedBookSnapshot: { book: null, orders: [], levels: [] } } });
      if (query.includes("GetCandles"))
        return reply({ data: { candles: { supported: true, coverage: "COMPLETE", candles: [] } } });
    }
    return route.fulfill({ status: 503 });
  });
  const ticket = page.locator(".prediction-ticket");
  const form = ticket.locator("form");
  const resume = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.goto(origin + "/predictions/" + address, { timeout: 90000 });
  try {
    await page.getByRole("button", { name: "End trading session" }).first().waitFor();
    await form.waitFor();
    response = 503;
    status.chainTime = 103;
    await ticket.getByText(/Couldn’t verify/).waitFor();
    assert.equal(await form.count(), 0);
    assert.equal(await ticket.getByText(/Connect your wallet/).count(), 0);
    response = 200;
    await form.waitFor();
    assert.equal(await page.getByRole("button", { name: "End trading session" }).count(), 0);
    await page.getByText(/Your passkey approves/).first().waitFor();
    response = 409;
    await resume();
    await ticket.getByText(/Couldn’t verify/).waitFor();
    response = 200;
    await ticket.getByRole("button", { name: "Refresh" }).click();
    await form.waitFor();
    status.sponsorEnabled = false;
    await resume();
    await ticket.getByText("Trading sponsorship is unavailable.").waitFor();
    response = 401;
    await resume();
    await ticket.getByRole("link", { name: "Continue with a passkey" }).waitFor();
    // A linked address alone is not a connected extension. Clean expiry
    // should leave this ticket ready for the next user-initiated approval.
    response = 200;
    data.collateralMint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
    user.wallet = "So11111111111111111111111111111111111111112";
    status.sponsorEnabled = true;
    status.chainTime = 100;
    await page.reload();
    const end = page.getByRole("button", { name: "End trading session" }).first();
    await end.waitFor();
    status.chainTime = 103;
    await end.waitFor({ state: "detached" });
    await form.waitFor();
    await page.getByText(/Your passkey approves/).first().waitFor();
    const manage = page.getByRole("link", { name: /Manage mobile wallet funds/ }).first();
    assert.equal(await manage.getAttribute("href"), "/wallet/access?mint=" + data.collateralMint);
    data.collateralMint = user.wallet;
    await page.reload();
    await ticket.getByText(/doesn’t support passkey trading/).waitFor();
    assert.equal(await form.count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS: expiry, transient outage, retry, sponsorship and expired login");
  } catch (error) {
    console.error(errors, (await page.locator("body").innerText()).slice(0, 1200));
    throw error;
  }
} finally {
  await browser.close();
}
