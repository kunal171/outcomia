/** Arweave uploads for devnet scripts, through Turbo's free allowance and
 * signed with a local Solana keypair. Each upload is read back from the
 * gateway until it serves the exact bytes. Uploads are remembered by SHA-256
 * in `cacheFile`, so reruns reuse them instead of uploading again. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const bs58 = require("bs58").default ?? require("bs58");
export const GATEWAY = "https://turbo-gateway.com/raw/";

export function arweaveUploader(keypair, { cacheFile, dryRun = false } = {}) {
  let turbo;
  const cache =
    cacheFile && fs.existsSync(cacheFile)
      ? JSON.parse(fs.readFileSync(cacheFile, "utf8"))
      : {};
  /** Uploads `bytes` (Buffer) and returns `{ uri, id, sha256 }`. */
  return async function upload(
    bytes,
    {
      documentType,
      contentType = "application/json",
      receiptId,
      onReceipt,
      readAttempts = 30,
    },
  ) {
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    if (dryRun) return { uri: `ar://${"x".repeat(42)}A`, id: null, sha256 };
    if (cache[sha256]) return { ...cache[sha256], sha256 };
    if (!receiptId && !turbo) {
      const { TurboFactory } = await import(
        require.resolve("@ardrive/turbo-sdk")
      );
      turbo = TurboFactory.authenticated({
        privateKey: bs58.encode(keypair.secretKey),
        token: "solana",
      });
    }
    const receipt = receiptId
      ? { id: receiptId }
      : await turbo.upload({
          signal: AbortSignal.timeout(60000),
          data: bytes,
          dataItemOpts: {
            tags: [
              { name: "Content-Type", value: contentType },
              { name: "App-Name", value: "Outcomia" },
              { name: "Document-Type", value: documentType },
              { name: "Schema-Version", value: "1" },
            ],
          },
        });
    if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(receipt.id))
      throw new Error(`Turbo returned an invalid upload ID: ${receipt.id}`);
    if (!receiptId) await onReceipt?.(receipt.id);
    for (let i = 0; i < readAttempts; i++) {
      const r = await fetch(`${GATEWAY}${receipt.id}`, {
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (r?.ok && Buffer.from(await r.arrayBuffer()).equals(bytes)) {
        const saved = { uri: `ar://${receipt.id}`, id: receipt.id };
        cache[sha256] = saved;
        if (cacheFile) {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2));
        }
        return { ...saved, sha256 };
      }
      if (i + 1 < readAttempts)
        await new Promise((resolve) => setTimeout(resolve, 4000));
    }
    throw new Error(
      `${documentType} ${receipt.id} was not served back in time`,
    );
  };
}
