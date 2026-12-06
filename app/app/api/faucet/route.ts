import { createHash } from "node:crypto";

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  getMint,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  clusterApiUrl,
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
  Transaction,
} from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import {
  resolveHeliusDevnetUrl,
  serverConnectionConfig,
} from "../../../lib/rpc-config";
import { TEST_USDC_MINT } from "../../../lib/collateral-display";
import { verifyFaucetClaim } from "../../../lib/faucet-claim-server";

/** outcomia-tUSDC: test collateral for the demo prediction markets. It has
 * its own claim counters, so it never consumes a tBTC/tUSDT claim. */
const TEST_USDC_CLAIM_ATOMS = BigInt("1000000000"); // 1,000 tokens at 6 decimals

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FaucetConfig = {
  authority: Keypair;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  baseClaimAtoms: bigint;
  quoteClaimAtoms: bigint;
  rpcUrl: string;
  walletLimit: number;
  ipLimit: number;
  windowSeconds: number;
};

type Counter = { count: number; expiresAt: number };

// This fallback exists only for a single local development process. Vercel
// instances do not share memory, so production fails closed unless durable
// Upstash credentials are configured.
const localCounters = new Map<string, Counter>();

const RATE_LIMIT_SCRIPT = `
local wallet_count = redis.call("INCR", KEYS[1])
if wallet_count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[3]) end
local ip_count = redis.call("INCR", KEYS[2])
if ip_count == 1 then redis.call("EXPIRE", KEYS[2], ARGV[3]) end
local wallet_ttl = redis.call("TTL", KEYS[1])
local ip_ttl = redis.call("TTL", KEYS[2])
local retry_after = math.max(wallet_ttl, ip_ttl)
if wallet_count > tonumber(ARGV[1]) or ip_count > tonumber(ARGV[2]) then
  return {0, retry_after}
end
return {1, retry_after}
`;

// Gives a claim back after a failed mint, never going below zero.
const REFUND_SCRIPT = `
for i = 1, 2 do
  if tonumber(redis.call("GET", KEYS[i]) or "0") > 0 then redis.call("DECR", KEYS[i]) end
end
return 1
`;

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return value;
}

function positiveAtoms(name: string): bigint {
  const raw = requiredEnvironment(name);
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`${name} must be a positive integer in atomic units`);
  }
  return BigInt(raw);
}

function readAuthority(): Keypair {
  const raw = requiredEnvironment("FAUCET_AUTHORITY_SECRET_KEY");
  let bytes: unknown;

  try {
    bytes = JSON.parse(raw);
  } catch {
    throw new Error("FAUCET_AUTHORITY_SECRET_KEY must be a JSON byte array");
  }

  if (
    !Array.isArray(bytes) ||
    bytes.length !== 64 ||
    bytes.some(
      (value) =>
        !Number.isInteger(value) || Number(value) < 0 || Number(value) > 255,
    )
  ) {
    throw new Error(
      "FAUCET_AUTHORITY_SECRET_KEY must contain exactly 64 byte values",
    );
  }

  return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
}

function readConfig(): FaucetConfig {
  return {
    authority: readAuthority(),
    baseMint: new PublicKey(requiredEnvironment("FAUCET_BASE_MINT")),
    quoteMint: new PublicKey(requiredEnvironment("FAUCET_QUOTE_MINT")),
    baseClaimAtoms: positiveAtoms("FAUCET_BASE_CLAIM_ATOMS"),
    quoteClaimAtoms: positiveAtoms("FAUCET_QUOTE_CLAIM_ATOMS"),
    rpcUrl:
      process.env.FAUCET_SOLANA_RPC_URL?.trim() ||
      resolveHeliusDevnetUrl(
        process.env.HELIUS_RPC_URL,
        process.env.HELIUS_API_KEY,
      ) ||
      process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() ||
      clusterApiUrl("devnet"),
    walletLimit: positiveInteger("FAUCET_WALLET_LIMIT", 1),
    ipLimit: positiveInteger("FAUCET_IP_LIMIT", 5),
    windowSeconds: positiveInteger("FAUCET_WINDOW_SECONDS", 3_600),
  };
}

function requesterIp(request: NextRequest): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    "unknown"
  );
}

function localIncrement(key: string, limit: number, windowSeconds: number) {
  const now = Date.now();
  const current = localCounters.get(key);
  const counter =
    !current || current.expiresAt <= now
      ? { count: 1, expiresAt: now + windowSeconds * 1_000 }
      : { count: current.count + 1, expiresAt: current.expiresAt };

  localCounters.set(key, counter);
  return {
    allowed: counter.count <= limit,
    retryAfter: Math.max(1, Math.ceil((counter.expiresAt - now) / 1_000)),
  };
}

function counterKeys(request: NextRequest, wallet: PublicKey, scope: string) {
  const ipHash = createHash("sha256")
    .update(requesterIp(request))
    .digest("hex");
  // Persistent counter names survive rebranding; changing them would reset quotas.
  return {
    walletKey: `tidebook:faucet:${scope}wallet:${wallet.toBase58()}`,
    ipKey: `tidebook:faucet:${scope}ip:${ipHash}`,
  };
}

/** Hands a claim back when the mint did not go through, so a failure does
 * not use up the wallet's or the IP's claim. Best effort. */
async function refundRateLimit(
  request: NextRequest,
  wallet: PublicKey,
  scope: string,
) {
  const { walletKey, ipKey } = counterKeys(request, wallet, scope);
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  try {
    if (!redisUrl || !redisToken) {
      for (const key of [walletKey, ipKey]) {
        const counter = localCounters.get(key);
        if (counter && counter.count > 0) counter.count -= 1;
      }
      return;
    }
    await fetch(redisUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${redisToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(["EVAL", REFUND_SCRIPT, "2", walletKey, ipKey]),
      cache: "no-store",
    });
  } catch (cause) {
    console.error("Faucet refund failed", cause);
  }
}

async function enforceRateLimit(
  request: NextRequest,
  wallet: PublicKey,
  config: FaucetConfig,
  scope = "",
) {
  const { walletKey, ipKey } = counterKeys(request, wallet, scope);
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!redisUrl || !redisToken) {
    const localFallbackEnabled =
      process.env.FAUCET_ALLOW_IN_MEMORY_RATE_LIMIT?.trim().toLowerCase() ===
      "true";

    // Vercel always requires shared durable state, regardless of this flag.
    if (process.env.VERCEL || !localFallbackEnabled) {
      throw new Error("Durable faucet rate limiting is not configured");
    }

    const walletResult = localIncrement(
      walletKey,
      config.walletLimit,
      config.windowSeconds,
    );
    const ipResult = localIncrement(
      ipKey,
      config.ipLimit,
      config.windowSeconds,
    );
    return {
      allowed: walletResult.allowed && ipResult.allowed,
      retryAfter: Math.max(walletResult.retryAfter, ipResult.retryAfter),
    };
  }

  const response = await fetch(redisUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${redisToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify([
      "EVAL",
      RATE_LIMIT_SCRIPT,
      "2",
      walletKey,
      ipKey,
      String(config.walletLimit),
      String(config.ipLimit),
      String(config.windowSeconds),
    ]),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error("Rate-limit service is unavailable");
  }

  const payload = (await response.json()) as { result?: unknown };
  if (!Array.isArray(payload.result) || payload.result.length !== 2) {
    throw new Error("Rate-limit service returned an invalid response");
  }

  return {
    allowed: Number(payload.result[0]) === 1,
    retryAfter: Math.max(1, Number(payload.result[1]) || config.windowSeconds),
  };
}

export async function GET() {
  try {
    const config = readConfig();
    const durableRateLimit = Boolean(
      process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN,
    );

    return NextResponse.json({
      enabled:
        durableRateLimit ||
        (!process.env.VERCEL &&
          process.env.FAUCET_ALLOW_IN_MEMORY_RATE_LIMIT?.trim().toLowerCase() ===
            "true"),
      baseMint: config.baseMint.toBase58(),
      quoteMint: config.quoteMint.toBase58(),
      baseClaimAtoms: config.baseClaimAtoms.toString(),
      quoteClaimAtoms: config.quoteClaimAtoms.toString(),
      testUsdcMint: TEST_USDC_MINT,
      testUsdcClaimAtoms: TEST_USDC_CLAIM_ATOMS.toString(),
      windowSeconds: config.windowSeconds,
    });
  } catch {
    return NextResponse.json({ enabled: false });
  }
}

export async function POST(request: NextRequest) {
  // Set once a claim is counted, so a failed mint can hand it back.
  let counted: { claimant: PublicKey; scope: string } | null = null;
  try {
    const config = readConfig();
    // Only the wallet's owner can claim for it: the body must carry a
    // signature of the claim message for this site (issue #133).
    const claim = verifyFaucetClaim(
      await request.json().catch(() => null),
      request.nextUrl.host,
      Date.now(),
    );
    if ("error" in claim)
      return NextResponse.json({ error: claim.error }, { status: 400 });
    const claimant = claim.wallet;
    const testUsdc = claim.asset === "test-usdc";
    const scope = testUsdc ? "tusdc:" : "";

    const rateLimit = await enforceRateLimit(request, claimant, config, scope);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: "Faucet claim limit reached",
          retryAfter: rateLimit.retryAfter,
        },
        {
          status: 429,
          headers: { "retry-after": String(rateLimit.retryAfter) },
        },
      );
    }
    counted = { claimant, scope };

    const connection = new Connection(config.rpcUrl, serverConnectionConfig());
    if (testUsdc) {
      const mintKey = new PublicKey(TEST_USDC_MINT);
      const mint = await getMint(
        connection,
        mintKey,
        "confirmed",
        TOKEN_PROGRAM_ID,
      );
      if (!mint.mintAuthority?.equals(config.authority.publicKey))
        throw new Error("The faucet account is not the test USDC authority");
      const account = getAssociatedTokenAddressSync(mintKey, claimant);
      const signature = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(
          createAssociatedTokenAccountIdempotentInstruction(
            config.authority.publicKey,
            account,
            claimant,
            mintKey,
          ),
          createMintToInstruction(
            mintKey,
            account,
            config.authority.publicKey,
            TEST_USDC_CLAIM_ATOMS,
          ),
        ),
        [config.authority],
        { commitment: "confirmed" },
      );
      return NextResponse.json({ signature });
    }
    const [baseMint, quoteMint] = await Promise.all([
      getMint(connection, config.baseMint, "confirmed", TOKEN_PROGRAM_ID),
      getMint(connection, config.quoteMint, "confirmed", TOKEN_PROGRAM_ID),
    ]);
    for (const mint of [baseMint, quoteMint]) {
      if (!mint.mintAuthority?.equals(config.authority.publicKey)) {
        throw new Error(
          "The faucet account is not the configured mint authority",
        );
      }
    }

    const baseAccount = getAssociatedTokenAddressSync(
      config.baseMint,
      claimant,
    );
    const quoteAccount = getAssociatedTokenAddressSync(
      config.quoteMint,
      claimant,
    );
    const transaction = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(
        config.authority.publicKey,
        baseAccount,
        claimant,
        config.baseMint,
      ),
      createAssociatedTokenAccountIdempotentInstruction(
        config.authority.publicKey,
        quoteAccount,
        claimant,
        config.quoteMint,
      ),
      createMintToInstruction(
        config.baseMint,
        baseAccount,
        config.authority.publicKey,
        config.baseClaimAtoms,
      ),
      createMintToInstruction(
        config.quoteMint,
        quoteAccount,
        config.authority.publicKey,
        config.quoteClaimAtoms,
      ),
    );

    const signature = await sendAndConfirmTransaction(
      connection,
      transaction,
      [config.authority],
      { commitment: "confirmed" },
    );

    return NextResponse.json({ signature });
  } catch (cause) {
    console.error("Faucet claim failed", cause);
    // A confirmation timeout may still land, which at worst allows one extra
    // claim; refusing a user for our own failure is worse.
    if (counted) await refundRateLimit(request, counted.claimant, counted.scope);
    return NextResponse.json(
      { error: "The faucet could not complete this claim" },
      { status: 503 },
    );
  }
}
