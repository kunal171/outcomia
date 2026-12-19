// Run against a local app with Solana enabled and Canton disabled.
import assert from "node:assert/strict";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const origin = process.env.PASSKEY_TEST_ORIGIN ?? "http://localhost:3193";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(origin).hostname));
const browser = await chromium.launch({
  executablePath: process.env.PASSKEY_TEST_EXECUTABLE,
});

try {
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { user: null } });
    return route.continue();
  });
  await page.addInitScript(() => {
    const account = {
      address: "11111111111111111111111111111111",
      publicKey: new Uint8Array(32),
      chains: ["solana:devnet"],
      features: ["solana:signTransaction"],
    };
    const wallet = {
      name: "Solflare",
      version: "1.0.0",
      icon: "data:image/svg+xml;base64,PHN2Zy8+",
      chains: account.chains,
      accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", async connect() { return { accounts: [account] }; } },
        "standard:events": { version: "1.0.0", on() { return () => {}; } },
        "solana:signTransaction": {
          version: "1.0.0",
          supportedTransactionVersions: ["legacy", 0],
          async signTransaction() { throw new Error("Signing disabled"); },
        },
      },
    };
    window.addEventListener("wallet-standard:app-ready", ({ detail }) => {
      window.injectSolflare = () => detail.register(wallet);
      if (sessionStorage.timing === "hydration") queueMicrotask(window.injectSolflare);
      else if (sessionStorage.timing === "late") setTimeout(window.injectSolflare, 600);
      else if (!sessionStorage.timing) window.injectSolflare();
    });
  });

  const connect = page.getByRole("button", { name: "Connect wallet", exact: true }).first();
  const solflare = page.locator("dialog[open]").getByRole("button", { name: /Solflare/ });
  const connected = page.getByRole("button", { name: "Disconnect", exact: true }).first();
  await page.goto(origin + "/wallet/access");
  await connect.click();
  await solflare.click();
  await connected.waitFor();

  for (const timing of ["hydration", "late", "missing"]) {
    await page.evaluate((value) => { sessionStorage.timing = value; }, timing);
    await page.reload();
    if (timing !== "missing") {
      await connected.waitFor({ timeout: 8000 });
      continue;
    }
    await page.waitForFunction(() => !sessionStorage.getItem("outcomia:active-chain"));
    await connect.click();
    await page.evaluate(() => { window.injectSolflare(); });
    await solflare.click();
    await connected.waitFor();
  }
  console.log("Solflare restored during hydration and late registration, and recovered after timeout.");
} finally {
  await browser.close();
}
