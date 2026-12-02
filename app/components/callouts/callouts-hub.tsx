"use client";
/** Every public market you can call, by category, plus the challenges you
 * made and the ones sent to your wallet. Readable without a wallet. */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { utils } from "@anchor-lang/core";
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
import { PROGRAM_ID } from "../../lib/solana";
import { GameDayTabs } from "../gameday/gameday-tabs";
import { useI18n } from "../preferences-provider";
import { CalloutShell } from "./callout-view";
import outcomiaIdl from "../../idl/outcomia.json";

interface Row {
  key: PublicKey;
  market: PredictionMarketAccount;
  name: string;
  category: Category;
}
type Filter = Category | "all";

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
    [mine, setMine] = useState<
      { address: PublicKey; account: ChallengeAccount; incoming: boolean }[]
    >([]);

  useEffect(() => {
    let dead = false;
    (async () => {
      const a = getOutcomiaAccounts(reader);
      const now = Math.floor(Date.now() / 1000);
      const [markets, clubs] = await Promise.all([
        a.predictionMarket.all(),
        clubAccounts(reader).clubMarket.all(),
      ]);
      const club = new Set(clubs.map((c) => c.account.market.toBase58()));
      const open = markets.filter(
        (m) =>
          "open" in m.account.status &&
          m.account.closeTs.toNumber() > now &&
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
          return {
            key: m.publicKey,
            market: m.account as PredictionMarketAccount,
            name,
            category: categoryOf(name),
          };
        })
        .filter((r) => !/^smoke test/i.test(r.name))
        .sort((x, y) => x.market.closeTs.cmp(y.market.closeTs));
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
    const query = (offset: number) =>
      connection.getProgramAccounts(PROGRAM_ID, {
        commitment: "confirmed",
        filters: [
          { memcmp: { offset: 0, bytes: CHALLENGE_DISCRIMINATOR } },
          { memcmp: { offset, bytes: owner } },
        ],
      });
    Promise.all([query(CREATOR_OFFSET), query(INVITEE_OFFSET)])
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

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.category] = (c[r.category] ?? 0) + 1;
    return c;
  }, [rows]);
  const shown = (rows ?? []).filter(
    (r) => filter === "all" || r.category === filter,
  );
  const nameOf = (market: PublicKey) =>
    rows?.find((r) => r.key.equals(market))?.name ?? t("Prediction market");

  return (
    <CalloutShell wide>
      <GameDayTabs active="callouts" />
      <header className="callouts-head">
        <h1 className="ui-h2">{t("Callouts")}</h1>
        <p className="ui-lead">
          {t(
            "Pick any market, take a side and send it to a friend: privately by link, to one wallet, or as a public order.",
          )}
        </p>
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
                            .payoutPerContract ??
                            c.price.muln(0).addn(1_000_000),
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

      <div className="callouts-filters" role="group" aria-label={t("Category")}>
        {(["all", ...CATEGORIES] as const).map((c) =>
          c === "all" || counts[c] ? (
            <button
              key={c}
              type="button"
              aria-pressed={filter === c}
              onClick={() => setFilter(c)}
            >
              {t(c === "all" ? "All" : CATEGORY_LABELS[c])}{" "}
              <small>{counts[c] ?? 0}</small>
            </button>
          ) : null,
        )}
      </div>

      {issue && <p role="alert">{t(issue)}</p>}
      {!rows && !issue && <p role="status">{t("Loading markets…")}</p>}
      {rows && shown.length === 0 && (
        <p className="callout-note">{t("No open markets in this category.")}</p>
      )}
      <ul className="callouts-markets">
        {shown.map((r) => (
          <li key={r.key.toBase58()} className="ui-card">
            <p className="ui-eyebrow">{t(CATEGORY_LABELS[r.category])}</p>
            <h3>{r.name}</h3>
            <p className="callout-meta">
              {t("Trading closes {value0}", {
                value0: predictionCloseLabel(r.market.closeTs, locale),
              })}
            </p>
            <div className="ui-actions">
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
        ))}
      </ul>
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
