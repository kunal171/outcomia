/** Local UI regression. Start Next with passkeys, smart wallets and indexer
 * enabled. All API responses are fixtures, including the signed-in identity. */
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const origin = process.env.PASSKEY_TEST_ORIGIN ?? "http://127.0.0.1:3193";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(origin).hostname));
const browser = await chromium.launch({ executablePath: process.env.PASSKEY_TEST_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let user = { id: "fixture", wallet: null, parties: [], signedInWith: "passkey", hasPasskey: true };
  let profile = null;
  let logouts = 0;
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const reply = (json) => route.fulfill({ json });
    switch (url.pathname) {
      case "/api/indexer/auth/me": return reply(user);
      case "/api/indexer/auth/logout":
        logouts++;
        user = null;
        return reply(null);
      case "/api/indexer/auth/smart-wallet": return reply({ status: "not_enrolled" });
      case "/api/gameday/fixtures": return reply({ fixtures: [] });
      case "/api/indexer/graphql": {
        const { query, variables } = req.postDataJSON();
        if (query.includes("updateProfile")) {
          profile = { ...variables.input, wallet: null, cantonParties: [], createdAt: "2026-01-01" };
          return reply({ data: { updateProfile: profile } });
        }
        if (query.includes("myProfile")) return reply({ data: { myProfile: profile } });
        if (query.includes("profile(")) return reply({ data: { profile } });
        return reply({ errors: [{ message: "No fixture" }] });
      }
      default: return route.fulfill({ status: 503 });
    }
  });
  const nav = (name) => page.locator("#outcomia-desktop-navigation").getByRole("link", { name, exact: true });
  await page.goto(origin + "/esports", { timeout: 90000 });
  await nav("My profile").waitFor();
  await page.getByRole("tab", { name: "Tracking" }).click();
  const screen = page.locator(".es-tracking .es-aim-screen");
  await screen.getByRole("button", { name: "Start" }).click();
  await screen.locator(".es-tracking-target").waitFor();
  await screen.hover();
  await page.mouse.move(1, 1);
  await screen.hover();
  assert.equal(await screen.evaluate((el) => getComputedStyle(el).cursor), "crosshair");
  assert.equal(await screen.evaluate((el) => getComputedStyle(el).touchAction), "none");
  await nav("GameDay").click();
  await page.waitForURL("**/gameday/live");
  await nav("Esports").click();
  await page.waitForURL("**/esports");
  await page.goBack();
  await page.waitForURL("**/gameday/live");
  await nav("My profile").click();
  const username = page.locator('input[placeholder="satoshi_n"]');
  await username.fill("fixture_user");
  await page.getByRole("button", { name: "Create profile" }).click();
  await page.getByRole("link", { name: /View public profile/ }).waitFor();
  await page.reload();
  await username.waitFor();
  assert.equal(await username.inputValue(), "fixture_user");
  await username.fill("fixture_updated");
  await page.getByRole("button", { name: "Save profile" }).click();
  await page.locator('a[href="/u/fixture_updated"]').click();
  await page.getByRole("heading", { name: "@fixture_updated" }).waitFor();
  assert.equal(logouts, 0);
  const linked = { ...user, wallet: "So11111111111111111111111111111111111111112" };
  await nav("Esports").click();
  await page.waitForURL("**/esports");
  user = null;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator(".app-sidebar").waitFor({ state: "detached" });
  assert.equal(logouts, 0);
  user = linked;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/esports");
  await page.getByRole("button", { name: "Open navigation" }).click();
  const drawer = page.getByRole("dialog", { name: "Navigation menu" });
  assert.equal(await drawer.getByRole("link", { name: "My profile" }).getAttribute("href"), "/u/" + user.wallet);
  await drawer.getByRole("link", { name: "Wallet", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("link", { name: "Continue with a passkey" }).first().waitFor();
  assert.equal(logouts, 1);
  await page.goto(origin + "/esports");
  await page.getByRole("tab", { name: "Tracking" }).waitFor();
  assert.equal(await page.locator(".app-sidebar").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: tracking cursor, navigation, profile creation/reload, linked mobile menu, sign-out and guest preview");
} finally {
  await browser.close();
}
