"use client";
/** Every public market you can call, with search, category, closing-time and
 * sort filters, plus the challenges you made and the ones sent to your
 * wallet. Readable without a wallet. */
import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { BN, utils } from "@anchor-lang/core";
import { challengePath, type ChallengeAccount } from "../../lib/challenges";
import { clubAccounts } from "../../lib/clubs";
import { displayMetadata } from "../../lib/collateral-display";
import {
  CATEGORIES,
  CATEGORY_LABELS,
  categoryOf,
  type Category,
} from "../../lib/market-categories";
import {
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import { predictionCloseLabel } from "../../lib/prediction-display";
import type { PredictionMarketAccount } from "../../lib/prediction";
import { bestBuyPrice, sharedAccounts } from "../../lib/shared";
import { PROGRAM_ID } from "../../lib/solana";
import { GameDayTabs } from "../gameday/gameday-tabs";
import { Pagination, usePage } from "../pagination";
import { useI18n } from "../preferences-provider";
import { CalloutShell } from "./callout-view";
import outcomiaIdl from "../../idl/outcomia.json";

interface Row {
  key: PublicKey;
  market: PredictionMarketAccount;
  name: string;
  category: Category;
  /** Cents to buy YES and NO now, when the book has offers. */
  yes: number | null;
  no: number | null;
}
type Filter = Category | "all";
type Closing = "any" | "day" | "week" | "month";
type Sort = "soon" | "late" | "name";

const CLOSING_SECONDS: Record<Closing, number> = {
  any: Infinity,
  day: 86_400,
  week: 7 * 86_400,
  month: 31 * 86_400,
};
/** Full colours read from the outcome-hue tokens in theme.css. */
const CATEGORY_COLORS: Record<Category, string> = {
  football: "rgb(var(--hue-3-rgb))",
  crypto: "rgb(var(--hue-4-rgb))",
  economy: "rgb(var(--hue-2-rgb))",
  sports: "rgb(var(--hue-1-rgb))",
  other: "rgb(var(--hue-6-rgb))",
};

/** Byte offsets in a Challenge account: creator after the discriminator and
 * market, invitee after the creator and the u64 id. */
const CREATOR_OFFSET = 8 + 32;
const INVITEE_OFFSET = 8 + 32 + 32 + 8;
const CHALLENGE_DISCRIMINATOR = utils.bytes.bs58.encode(
  Buffer.from(
    (
      outcomiaIdl.accounts.find((a) => a.name === "Challenge") as {
        discriminator: number[];
      }
    ).discriminator,
  ),
);

const cents = (price: BN | null, payout: BN) =>
  price
    ? Math.round((Number(price.toString()) / Number(payout.toString())) * 100)
    : null;

/** "3d 4h", "5h 12m" or "8m" until `close`. */
function timeLeft(close: number, now: number) {
  const s = Math.max(0, close - now);
  const d = Math.floor(s / 86_400),
    h = Math.floor((s % 86_400) / 3_600),
    m = Math.floor((s % 3_600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${Math.max(m, 1)}m`;
}

/** Chat-style bubbles for the hero. Decorative, invented prices. */
function HeroBubbles() {
  const { t } = useI18n();
  const bubbles = [
    { side: "yes", text: t("I say YES at 62¢. You in?") },
    { side: "no", text: t("You're on. NO at 38¢.") },
    { side: "won", text: t("Settled. Winner takes the pot.") },
  ];
  return (
    <div className="cx-bubbles" aria-hidden="true">
      <svg className="cx-thread" viewBox="0 0 200 240">
        <path d="M40 30C150 60 40 120 150 140S60 210 120 230" pathLength={1} />
      </svg>
      {bubbles.map((b, i) => (
        <div
          key={b.side}
          className={`cx-bubble cx-bubble-${b.side}`}
          style={{ "--i": i } as CSSProperties}
        >
          <span className="cx-avatar" />
          <span>{b.text}</span>
        </div>
      ))}
    </div>
  );
}

export function CalloutsHub() {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [rows, setRows] = useState<Row[] | null>(null),
    [issue, setIssue] = useState<string | null>(null),
    [filter, setFilter] = useState<Filter>("all"),
    [query, setQuery] = useState(""),
    [closing, setClosing] = useState<Closing>("any"),
    [sort, setSort] = useState<Sort>("soon"),
    [now, setNow] = useState(() => Math.floor(Date.now() / 1000)),
    [mine, setMine] = useState<
      { address: PublicKey; account: ChallengeAccount; incoming: boolean }[]
    >([]);

  // Countdowns tick once a minute.
  useEffect(() => {
    const timer = setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      60_000,
    );
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let dead = false;
    (async () => {
      const a = getOutcomiaAccounts(reader);
      const at = Math.floor(Date.now() / 1000);
      const [markets, clubs, books] = await Promise.all([
        a.predictionMarket.all(),
        clubAccounts(reader).clubMarket.all(),
        sharedAccounts(reader)
          .sharedBook.all()
          .catch(() => []),
      ]);
      const club = new Set(clubs.map((c) => c.account.market.toBase58()));
      const bookOf = new Map(
        books.map((b) => [b.account.market.toBase58(), b.account]),
      );
      const open = markets.filter(
        (m) =>
          "open" in m.account.status &&
          m.account.closeTs.toNumber() > at &&
          !club.has(m.publicKey.toBase58()),
      );
      const metadata = await Promise.all(
        open.map((m) =>
          a.marketMetadata.fetchNullable(m.account.metadata).catch(() => null),
        ),
      );
      return open
        .map((m, i) => {
          const meta = metadata[i]
            ? (displayMetadata(metadata[i]) as MarketMetadataAccount)
            : null;
          const name = meta?.displayName || m.publicKey.toBase58();
          const book = bookOf.get(m.publicKey.toBase58());
          return {
            key: m.publicKey,
            market: m.account as PredictionMarketAccount,
            name,
            category: categoryOf(name),
            yes: book
              ? cents(bestBuyPrice(book, "yes"), book.payoutPerContract)
              : null,
            no: book
              ? cents(bestBuyPrice(book, "no"), book.payoutPerContract)
              : null,
          };
        })
        .filter((r) => !/^smoke test/i.test(r.name));
    })()
      .then((value) => !dead && setRows(value))
      .catch((cause) => {
        if (!dead)
          setIssue(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      dead = true;
    };
  }, [reader]);

  // Read the chain directly: the index may not know challenge accounts.
  useEffect(() => {
    let dead = false;
    if (!wallet) return setMine([]);
    const owner = wallet.publicKey.toBase58();
    const fetchBy = (offset: number) =>
      connection.getProgramAccounts(PROGRAM_ID, {
        commitment: "confirmed",
        filters: [
          { memcmp: { offset: 0, bytes: CHALLENGE_DISCRIMINATOR } },
          { memcmp: { offset, bytes: owner } },
        ],
      });
    Promise.all([fetchBy(CREATOR_OFFSET), fetchBy(INVITEE_OFFSET)])
      .then(([made, received]) => {
        if (dead) return;
        const decode = (data: Buffer) =>
          reader.coder.accounts.decode("challenge", data) as ChallengeAccount;
        setMine([
          ...received.map((r) => ({
            address: r.pubkey,
            account: decode(r.account.data),
            incoming: true,
          })),
          ...made.map((r) => ({
            address: r.pubkey,
            account: decode(r.account.data),
            incoming: false,
          })),
        ]);
      })
      .catch(() => !dead && setMine([]));
    return () => {
      dead = true;
    };
  }, [wallet, connection, reader]);

  // Category counts follow the other filters, so a chip never promises
  // markets the list will not show.
  const narrowed = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (rows ?? []).filter(
      (r) =>
        r.market.closeTs.toNumber() - now <= CLOSING_SECONDS[closing] &&
        (!words || r.name.toLowerCase().includes(words)),
    );
  }, [rows, query, closing, now]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: narrowed.length };
    for (const r of narrowed) c[r.category] = (c[r.category] ?? 0) + 1;
    return c;
  }, [narrowed]);
  const shown = useMemo(
    () =>
      narrowed
        .filter((r) => filter === "all" || r.category === filter)
        .sort((x, y) =>
          sort === "name"
            ? x.name.localeCompare(y.name)
            : sort === "late"
              ? y.market.closeTs.cmp(x.market.closeTs)
              : x.market.closeTs.cmp(y.market.closeTs),
        ),
    [narrowed, filter, sort],
  );
  const listKey = `${filter}|${closing}|${sort}|${query.trim()}`;
  const pg = usePage(shown, listKey, 12);
  const closingToday = (rows ?? []).filter(
    (r) => r.market.closeTs.toNumber() - now <= 86_400,
  ).length;
  const filtered = filter !== "all" || query.trim() !== "" || closing !== "any";
  const clear = () => {
    setFilter("all");
    setQuery("");
    setClosing("any");
  };
  const nameOf = (market: PublicKey) =>
    rows?.find((r) => r.key.equals(market))?.name ?? t("Prediction market");

  return (
    <CalloutShell wide>
      <GameDayTabs active="callouts" />
      <header className="cx-hero">
        <div className="cx-hero-copy">
          <p className="ui-eyebrow">{t("Callouts")}</p>
          <h1 className="cx-title">
            {t("Call it.")} <span>{t("Send it.")}</span> {t("Settle it.")}
          </h1>
          <p className="ui-lead">
            {t(
              "Pick any market, take a side and send it to a friend: privately by link, to one wallet, or as a public order.",
            )}
          </p>
          <dl className="cx-stats">
            <div>
              <dt>{t("Open markets")}</dt>
              <dd>{rows ? rows.length : "—"}</dd>
            </div>
            <div>
              <dt>{t("Closing in 24h")}</dt>
              <dd>{rows ? closingToday : "—"}</dd>
            </div>
            <div>
              <dt>{t("Your challenges")}</dt>
              <dd>{wallet ? mine.length : "—"}</dd>
            </div>
          </dl>
        </div>
        <HeroBubbles />
      </header>

      {mine.length > 0 && (
        <section className="callouts-mine" aria-labelledby="callouts-mine">
          <h2 id="callouts-mine" className="ui-h3">
            {t("Your challenges")}
          </h2>
          <ul>
            {mine.map(({ address, account: c, incoming }) => (
              <li key={address.toBase58()}>
                <Link href={challengePath(c.market, c.creator, c.challengeId)}>
                  <span className="ui-badge" data-incoming={incoming}>
                    {t(incoming ? "For you" : "Sent")}
                  </span>
                  <strong>{nameOf(c.market)}</strong>
                  <small>
                    {t("{value0} at {value1}¢ × {value2}", {
                      value0: t("yes" in c.outcome ? "YES" : "NO"),
                      value1: c.price
                        .muln(100)
                        .div(
                          rows?.find((r) => r.key.equals(c.market))?.market
                            .payoutPerContract ?? new BN(1_000_000),
                        )
                        .toString(),
                      value2: c.quantity.toString(),
                    })}
                  </small>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="cx-bar">
        <label className="cx-search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search markets")}
            aria-label={t("Search markets")}
          />
        </label>
        <label className="cx-select">
          <span>{t("Closing")}</span>
          <select
            value={closing}
            onChange={(e) => setClosing(e.target.value as Closing)}
          >
            <option value="any">{t("Any time")}</option>
            <option value="day">{t("Within 24 hours")}</option>
            <option value="week">{t("This week")}</option>
            <option value="month">{t("This month")}</option>
          </select>
        </label>
        <label className="cx-select">
          <span>{t("Sort")}</span>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
          >
            <option value="soon">{t("Closing soon")}</option>
            <option value="late">{t("Closing last")}</option>
            <option value="name">{t("Name A–Z")}</option>
          </select>
        </label>
      </div>

      <div
        className="cx-chips"
        id="cx-chips"
        role="group"
        aria-label={t("Category")}
      >
        {(["all", ...CATEGORIES] as const).map((c) =>
          c === "all" || counts[c] ? (
            <button
              key={c}
              type="button"
              aria-pressed={filter === c}
              style={
                c === "all"
                  ? undefined
                  : ({ "--c": CATEGORY_COLORS[c] } as CSSProperties)
              }
              onClick={() => setFilter(c)}
            >
              {c !== "all" && <i aria-hidden="true" />}
              {t(c === "all" ? "All" : CATEGORY_LABELS[c])}{" "}
              <small>{counts[c] ?? 0}</small>
            </button>
          ) : null,
        )}
        <span className="cx-result" role="status">
          {rows && t("{value0} markets", { value0: shown.length })}
          {filtered && (
            <button type="button" className="cx-clear" onClick={clear}>
              {t("Clear filters")}
            </button>
          )}
        </span>
      </div>

      {issue && <p role="alert">{t(issue)}</p>}
      {!rows && !issue && (
        <ul className="cx-grid" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="cx-card cx-skeleton" />
          ))}
        </ul>
      )}
      {rows && shown.length === 0 && (
        <div className="cx-empty">
          <p>{t("No markets match these filters.")}</p>
          <button type="button" className="ui-btn" onClick={clear}>
            {t("Clear filters")}
          </button>
        </div>
      )}
      <ul className="cx-grid" id="cx-list" key={`${listKey}|${pg.page}`}>
        {pg.slice.map((r, i) => {
          const left = r.market.closeTs.toNumber() - now;
          return (
            <li
              key={r.key.toBase58()}
              className="cx-card"
              style={
                {
                  "--c": CATEGORY_COLORS[r.category],
                  "--i": Math.min(i, 12),
                } as CSSProperties
              }
            >
              <div className="cx-card-top">
                <p className="cx-cat">
                  <i aria-hidden="true" />
                  {t(CATEGORY_LABELS[r.category])}
                </p>
                <span
                  className="cx-clock"
                  data-urgent={left <= 86_400 || undefined}
                  title={t("Trading closes {value0}", {
                    value0: predictionCloseLabel(r.market.closeTs, locale),
                  })}
                >
                  {t("Closes in {value0}", {
                    value0: timeLeft(r.market.closeTs.toNumber(), now),
                  })}
                </span>
              </div>
              <h3>{r.name}</h3>
              <div className="cx-odds">
                {r.yes !== null || r.no !== null ? (
                  <>
                    <div className="cx-odds-labels">
                      <span className="cx-yes">
                        {t("YES")} {r.yes !== null ? `${r.yes}¢` : "—"}
                      </span>
                      <span className="cx-no">
                        {t("NO")} {r.no !== null ? `${r.no}¢` : "—"}
                      </span>
                    </div>
                    <div
                      className="cx-meter"
                      style={
                        {
                          "--p": `${r.yes ?? (r.no !== null ? 100 - r.no : 50)}%`,
                        } as CSSProperties
                      }
                    >
                      <span />
                    </div>
                  </>
                ) : (
                  <p className="cx-quiet">
                    {t("No offers yet. Be the first to call it.")}
                  </p>
                )}
              </div>
              <div className="ui-actions cx-actions">
                <Link
                  className="ui-btn ui-btn-primary"
                  href={`/c/new?market=${r.key.toBase58()}`}
                >
                  {t("Call a friend")}
                </Link>
                <Link
                  className="ui-btn"
                  href={`/predictions/${r.key.toBase58()}`}
                >
                  {t("Trade")}
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
      <Pagination
        page={pg.page}
        pages={pg.pages}
        total={pg.total}
        size={pg.size}
        onPage={pg.setPage}
        targetId="cx-chips"
      />
      {rows && rows.length > 0 && (
        <p className="callout-fine">
          {t(
            "Categories come from market names. Club markets are not listed; callouts are for public markets.",
          )}
        </p>
      )}
    </CalloutShell>
  );
}
