/** Server-only public discovery. No party argument, user credentials, generic
 * proxy path or command submission is accepted by this service. */
import {
  decodeContracts,
  disclosure,
  finalRecord,
  isListedClub,
  list,
  marketKey,
  obj,
  publicKinds,
  sameInstrument,
  single,
  templateId,
  text,
  type Catalog,
  type Contract,
  type Deployment,
} from "./model.ts";
export function deployment(env: NodeJS.ProcessEnv): Deployment | null {
  const packageId = env.CANTON_PACKAGE_ID,
    operator = env.CANTON_OPERATOR_PARTY,
    vault = env.CANTON_VAULT_PARTY,
    namespace = env.CANTON_PROTOCOL_NAME,
    synchronizerId = env.CANTON_SYNCHRONIZER_ID;
  if (
    !packageId ||
    !operator ||
    !vault ||
    !namespace ||
    !synchronizerId ||
    !env.CANTON_JSON_API_URL ||
    !env.CANTON_CATALOG_TOKEN
  )
    return null;
  const factoryPackageId = env.CANTON_FACTORY_PACKAGE_ID;
  if (
    !/^[a-f0-9]{64}$/.test(packageId) ||
    operator === vault ||
    (factoryPackageId !== undefined && !/^[a-f0-9]{64}$/.test(factoryPackageId))
  )
    throw new Error("Invalid Canton deployment configuration.");
  return {
    packageId,
    ...(factoryPackageId ? { factoryPackageId } : {}),
    operator,
    vault,
    namespace,
    synchronizerId,
    network: env.NEXT_PUBLIC_CANTON_NETWORK_ID ?? "canton:testnet",
    trading: env.CANTON_TRADING_ENABLED === "true",
    challengeHistory: env.CANTON_CHALLENGE_HISTORY_ENABLED === "true",
  };
}
export function endpoint(value: string): URL {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    (u.protocol !== "https:" &&
      !(
        u.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(u.hostname)
      ))
  )
    throw new Error("Invalid Canton service URL.");
  return u;
}
/** Parse a JSON response, reading at most `limit` bytes. A larger body is
 * refused while it streams, before it is all in memory. */
export async function readJson(
  response: Response,
  limit = 3_000_000,
): Promise<unknown> {
  if (!response.ok)
    throw new Error("Canton service is unavailable. Refresh and try again.");
  const tooLarge = () => new Error("Canton snapshot is too large.");
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) throw new Error("Empty Canton response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
/** Catalog pages: contracts per page, bytes per page, and pages per read.
 * Up to 10,000 contracts; past that the read fails and the cache serves the
 * last good catalog. */
export const CATALOG_PAGE_SIZE = 200;
export const CATALOG_PAGE_BYTES = 8_000_000;
export const CATALOG_MAX_PAGES = 50;
/** The market key of a market-scoped contract, or null for global ones. */
function marketOf(c: Contract): string | null {
  try {
    return marketKey(finalRecord(c));
  } catch {
    return null;
  }
}
export async function catalog(
  env: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
): Promise<Catalog | null> {
  const d = deployment(env);
  if (!d) return null;
  const base = endpoint(env.CANTON_JSON_API_URL!);
  const headers = {
    authorization: `Bearer ${env.CANTON_CATALOG_TOKEN}`,
    "content-type": "application/json",
  };
  const request = (path: string, body?: unknown) =>
    transport(new URL(path, base), {
      method: body ? "POST" : "GET",
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }).then((r) => readJson(r, CATALOG_PAGE_BYTES));
  const offset = obj(await request("/v2/state/ledger-end")).offset;
  if (!/^[0-9]+$/.test(String(offset)))
    throw new Error("Invalid ledger offset.");
  // Clubs are read only to pick out verified public listings for discovery.
  const kinds = [
    ...publicKinds,
    "LimitOrder",
    "MultiOrder",
    "Club",
    "MultiTradeFill",
    "MultiFullSetFill",
  ] as const;
  const eventFormat = {
    filtersByParty: {
      [d.operator]: {
        cumulative: kinds.map((k) => ({
          identifierFilter: {
            TemplateFilter: {
              value: {
                templateId: templateId(d, k),
                includeCreatedEventBlob: true,
              },
            },
          },
        })),
      },
    },
    verbose: true,
  };
  // One snapshot, read page by page at a fixed offset.
  const rows: unknown[] = [];
  let pageToken: string | undefined;
  for (let page = 0; ; page++) {
    if (page === CATALOG_MAX_PAGES)
      throw new Error("Canton catalog has too many contracts.");
    const result = obj(
      await request("/v2/state/active-contracts-page", {
        eventFormat,
        activeAtOffset: offset,
        maxPageSize: CATALOG_PAGE_SIZE,
        ...(pageToken ? { pageToken } : {}),
      }),
    );
    rows.push(...list(result.activeContracts ?? []));
    if (!result.nextPageToken) break;
    pageToken = text(result.nextPageToken);
  }
  const decoded = decodeContracts(rows, d);
  single(decoded, "Protocol");
  single(decoded, "VaultAuthority");
  single(decoded, "PositionRegistry");
  single(decoded, "OrderRegistry");
  // A book that lists an order missing from the snapshot hides only its own
  // market, not the whole catalog.
  const isOrder = (c: Contract) =>
    c.kind === "LimitOrder" || c.kind === "MultiOrder";
  const broken = new Set<string>();
  for (const book of decoded.filter(
    (c) => c.kind === "OrderBook" || c.kind === "MultiBook",
  ))
    for (const ref of list(book.data.orders))
      if (
        !decoded.some(
          (o) =>
            isOrder(o) &&
            o.id === obj(ref).order &&
            marketKey(o.data) === marketKey(book.data),
        )
      ) {
        broken.add(marketKey(book.data));
        break;
      }
  for (const key of broken)
    console.warn(
      `Canton catalog skipped a market with an incomplete book: ${key}`,
    );
  const all = decoded.filter((c) => !broken.has(marketOf(c) ?? ""));
  const orders = all.filter(isOrder);
  return {
    deployment: d,
    contracts: all
      .filter((c) => publicKinds.includes(c.kind) || isListedClub(c))
      .map((c) => {
        disclosure(c);
        return c;
      }),
    // Receipts become party-free history rows, newest first, at most 200.
    fills: all
      .filter(
        (c) => c.kind === "MultiTradeFill" || c.kind === "MultiFullSetFill",
      )
      .map((c) => {
        const plan = obj(c.data.plan);
        return c.kind === "MultiTradeFill"
          ? {
              market: marketKey(c.data),
              kind: "trade" as const,
              outcome: text(plan.outcome),
              price: text(plan.price),
              quantity: text(plan.quantity),
              executedAt: text(c.data.executedAt),
            }
          : {
              market: marketKey(c.data),
              kind: "set" as const,
              side: text(plan.side),
              quantity: text(plan.quantity),
              executedAt: text(c.data.executedAt),
            };
      })
      .sort((a, b) => b.executedAt.localeCompare(a.executedAt))
      .slice(0, 200),
    quotes: orders.map((c) => ({
      market: marketKey(c.data),
      side: text(c.data.side),
      outcome: text(c.data.outcome),
      price: text(c.data.price),
      quantity: text(c.data.quantity),
      orderId: text(c.data.orderId),
    })),
  };
}
/** Wraps a catalog read. A result is reused for `freshMs`, and requests that
 * arrive during a read share it. When a read fails, the last good catalog is
 * served for up to `staleMs`. */
export function catalogCache(
  read: () => Promise<Catalog | null>,
  { freshMs = 5_000, staleMs = 600_000, now = Date.now } = {},
) {
  let good: { at: number; value: Catalog | null } | null = null;
  let pending: Promise<Catalog | null> | null = null;
  return async (): Promise<Catalog | null> => {
    if (good && now() - good.at < freshMs) return good.value;
    pending ??= read()
      .then((value) => {
        good = { at: now(), value };
        return value;
      })
      .finally(() => {
        pending = null;
      });
    try {
      return await pending;
    } catch (error) {
      if (good && now() - good.at < staleMs) {
        console.error("Canton catalog read failed; serving the last good one");
        return good.value;
      }
      throw error;
    }
  };
}
/** Registry-specific context stays behind an explicitly configured read-only
 * provider. It supplies current factory prerequisites;
 * it cannot approve or execute any transaction. Live compatibility is deployment work. */
export async function registryContext(
  env: NodeJS.ProcessEnv,
  input: unknown,
  transport: typeof fetch = fetch,
) {
  const d = deployment(env);
  if (!d?.trading || !env.CANTON_REGISTRY_CONTEXT_URL)
    throw new Error("Canton transactions are not configured.");
  const request = obj(input);
  const party = text(request.party),
    action = text(request.action);
  if (
    ![
      "deposit",
      "withdraw",
      "buy",
      "sell",
      "split",
      "merge",
      "cancel",
      "clearDeparted",
      "match",
      "matchComplement",
      "redeem",
      "withdrawFees",
      "clubWithdrawFees",
      "multiSplit",
      "multiMerge",
      "multiRedeem",
      "multiBuy",
      "multiCancel",
      "multiClearDeparted",
      "multiMatch",
      "multiMatchFullSet",
      "multiWithdrawFees",
      "clubWithdrawMultiFees",
      "clubTopUpDeposit",
      "clubWithdrawDeposit",
      "clubClose",
      "dispute",
      "rule",
      "expireDispute",
      "claimBond",
      "multiDispute",
      "multiRule",
      "multiExpireDispute",
      "challenge",
      "acceptChallenge",
      "cancelChallenge",
      "expireChallenge",
    ].includes(action) ||
    party === d.vault
  )
    throw new Error("Invalid context request.");
  const instrument = obj(request.instrument);
  text(instrument.admin);
  text(instrument.id);
  const command = obj(request.command),
    exercise = obj(command.ExerciseCommand);
  if (!text(exercise.templateId).startsWith(`${d.packageId}:`))
    throw new Error("Foreign command context.");
  const args = obj(exercise.choiceArgument);
  if (args.owner !== undefined && args.owner !== party)
    throw new Error("Context owner mismatch.");
  const response = await transport(endpoint(env.CANTON_REGISTRY_CONTEXT_URL), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(env.CANTON_REGISTRY_CONTEXT_TOKEN
        ? { authorization: `Bearer ${env.CANTON_REGISTRY_CONTEXT_TOKEN}` }
        : {}),
    },
    body: JSON.stringify({
      party,
      action,
      instrument,
      contractIds: list(request.contractIds).map(text),
      command: obj(request.command),
      network: d.network,
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  }).then(readJson);
  const value = obj(response);
  if (
    value.party !== party ||
    value.network !== d.network ||
    !sameInstrument(value.instrument, instrument)
  )
    throw new Error("Registry context identity mismatch.");
  obj(value.extraArgs);
  list(value.disclosedContracts);
  return value;
}
