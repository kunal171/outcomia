"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  canAdd,
  POSITIONS,
  TEAM_SIZE,
  teamIssues,
  type Player,
} from "../../lib/team-pick";
import { ARWEAVE_ID } from "../../lib/arweave-read";
import { lineupScore, type MatchScore } from "../../lib/gameday-scoring";
import { useWalletSession } from "../wallet-session-provider";
import { useI18n } from "../preferences-provider";
import {
  UpcomingMatches,
  type TeamPickFixture as Fixture,
  type TeamPickSchedule,
} from "./upcoming-matches";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { getOutcomiaProgram } from "../../lib/outcomia";
import { useNetworkWallet } from "../network-wallet-provider";
import {
  fundGameDay,
  gameDayAccounts,
  gameDayEntry,
  GAME_DAY_STAKE,
  lineupCommitment,
  lineupSlots,
  pairPaidGameDay,
  refundPaidGameDay,
  settlePaidGameDay,
  verifyGameDayFixture,
  type GameDayTier,
  type ChainEntry,
} from "../../lib/gameday-chain";

type Team = {
  id: string;
  name: string;
  players: string[];
  captain: string;
  mode: "pool" | "link" | "friend" | "response";
  status: "waiting" | "matched" | "bye" | "expired";
  mine: boolean;
  paid_entry: string | null;
  paid_owner: string | null;
  tier: GameDayTier | null;
  settlement: {
    address: string;
    left: string;
    right: string;
    outcome: Record<string, object> | null;
    proposal: { proposedAt: string } | null;
  } | null;
  opponent: Pick<Team, "name" | "players" | "captain"> | null;
};
type Board = {
  fixture: Fixture & {
    open: boolean;
    starters: Player[];
    score: MatchScore | null;
    paidAddress: string | null;
    paidRulesUri: string | null;
    archives?: Partial<
      Record<"kickoff" | "result", { id: string; sha256: string }>
    >;
  };
  teams: Team[];
  signedIn: boolean;
  next: string | null;
};

class GameDayRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/indexer/gameday/teams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new GameDayRequestError(
      error?.error ?? "GameDay teams are unavailable.",
      response.status,
    );
  }
  return response.json();
}

/** Funding can confirm before the finalized account snapshot sees it. An
 * idempotent publication retry never resends the wallet transaction. */
async function publishPaidEntry(body: object) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(body);
    } catch (error) {
      if (
        attempt >= 11 ||
        !(error instanceof GameDayRequestError) ||
        error.status !== 409 ||
        !error.message.includes("indexed")
      )
        throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 4000));
    }
  }
}

/** Load the live contest separately from the existing fictional replay. */
export function TeamContests() {
  const { t } = useI18n();
  const [showUpcoming, setShowUpcoming] = useState(false);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [schedule, setSchedule] = useState<TeamPickSchedule[]>([]);
  const [fixture, setFixture] = useState("");
  const [invite, setInvite] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    setFixture(params.get("fixture") ?? "");
    setInvite(new URLSearchParams(window.location.hash.slice(1)).get("invite"));
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await request<{
          fixtures: Fixture[];
          schedule?: TeamPickSchedule[];
        }>({ action: "fixtures" }, controller.signal);
        if (controller.signal.aborted) return;
        setFixtures(response.fixtures);
        setSchedule(response.schedule ?? []);
        setError("");
        setFixture(
          (current) =>
            current ||
            response.fixtures.find((item) => item.kickoff > Date.now())?.id ||
            response.fixtures[0]?.id ||
            "",
        );
      } catch (error) {
        if (!controller.signal.aborted)
          setError(
            error instanceof Error
              ? error.message
              : "GameDay teams are unavailable.",
          );
      } finally {
        if (!controller.signal.aborted) {
          setReady(true);
          timer = setTimeout(refresh, 15000);
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <section
      className="gd-section gd-team-lobby"
      aria-labelledby="gd-contests-title"
    >
      <header className="gd-team-lobby-header">
        <div>
          <h1 className="gd-title" id="gd-contests-title">
            {t("Pick your matchday XI")}
          </h1>
          <p className="ui-lead">
            {t(
              "Choose 11 confirmed starters and a captain. Then join the pool or challenge a friend.",
            )}
          </p>
        </div>
        <button
          type="button"
          className={`ui-btn${showUpcoming ? "" : " ui-btn-primary"}`}
          aria-expanded={showUpcoming}
          aria-controls="gd-upcoming-panel"
          onClick={() => setShowUpcoming((open) => !open)}
        >
          {t("Upcoming matches")}
        </button>
      </header>
      <div id="gd-upcoming-panel" hidden={!showUpcoming}>
        {showUpcoming && (
          <UpcomingMatches
            contests={fixtures}
            schedule={schedule}
            onPick={(id) => {
              setFixture(id);
              setInvite(null);
              setShowUpcoming(false);
              document.getElementById("gd-contest-fixture")?.focus();
            }}
          />
        )}
      </div>
      {fixtures.length > 0 && (
        <label className="ui-field gd-contest-fixture">
          <span>{t("Fixture")}</span>
          <select
            id="gd-contest-fixture"
            className="ui-select"
            value={fixture}
            onChange={(event) => {
              setFixture(event.target.value);
              setInvite(null);
            }}
          >
            {!fixtures.some((item) => item.id === fixture) && (
              <option value={fixture}>Linked fixture</option>
            )}
            {fixtures.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {!ready && <p role="status">Loading fixtures…</p>}
      {ready && !fixture && !error && !showUpcoming && (
        <div className="gd-team-empty">
          <h2>{t("Waiting for confirmed lineups")}</h2>
          <p className="gd-note">
            {t(
              "You can build your team once both starting lineups are confirmed.",
            )}
          </p>
        </div>
      )}
      {fixture && <FixtureContest key={fixture} id={fixture} invite={invite} />}
    </section>
  );
}

type ContestProps = { id: string; invite: string | null };
type PaidWallet = {
  program: ReturnType<typeof getOutcomiaProgram>;
  key: PublicKey;
};

function FixtureContest(props: ContestProps) {
  const { chain } = useNetworkWallet();
  return chain === "solana" ? (
    <WalletFixture {...props} />
  ) : (
    <FixtureBoard {...props} />
  );
}

function WalletFixture(props: ContestProps) {
  const wallet = useAnchorWallet();
  const { connection } = useConnection();
  const paidWallet = useMemo(
    () =>
      wallet
        ? {
            program: getOutcomiaProgram(connection, wallet),
            key: wallet.publicKey,
          }
        : undefined,
    [connection, wallet],
  );
  return <FixtureBoard {...props} paidWallet={paidWallet} />;
}

function FixtureBoard({
  id,
  invite,
  paidWallet,
}: ContestProps & { paidWallet?: PaidWallet }) {
  const session = useWalletSession();
  const viewer = session?.user?.id;
  const [snapshot, setSnapshot] = useState<{
    viewer: string | undefined;
    after: string | null;
    board: Board;
  } | null>(null);
  const [tier, setTier] = useState<GameDayTier>("ten");
  const [terms, setTerms] = useState<{
    key: string;
    wallet: string;
    mint: PublicKey;
    fee: number;
    entry: ChainEntry | null;
  } | null>(null);
  const [termsError, setTermsError] = useState("");
  const [players, setPlayers] = useState<string[]>([]);
  const [captain, setCaptain] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<Team["mode"]>("pool");
  const [friend, setFriend] = useState("");
  const [autoMatch, setAutoMatch] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(invite);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const after = pages[pages.length - 1];
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const board =
    snapshot?.viewer === viewer && snapshot?.after === after
      ? snapshot?.board
      : null;

  // Poll while mounted to pick up remote acceptances and the scheduled draw.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const board = await request<Board>(
          { action: "board", fixture: id, invite, after },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setSnapshot({ viewer, after, board });
        setReadError("");
      } catch (error) {
        if (!controller.signal.aborted) setReadError((error as Error).message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, invite, after, viewer, revision]);

  const mine = board?.teams.find((team) => team.mine);
  const available = board?.teams.filter((team) => !team.mine) ?? [];
  const selected = available.find((team) => team.id === challenge);
  const starters = board?.fixture.starters ?? [];
  const valid =
    teamIssues(players, captain, starters).length === 0 &&
    name.trim().length > 0;
  const paidAddress = board?.fixture.paidAddress;
  const stakeTier = selected?.tier ?? mine?.tier ?? tier;
  const walletMatches = Boolean(
    paidWallet && session?.user?.wallet === paidWallet.key.toBase58(),
  );
  const canAccept = Boolean(
    selected &&
    (!mine || (mine.status === "waiting" && mine.tier === selected.tier)),
  );
  const paidTerms =
    terms?.key === paidAddress && terms?.wallet === paidWallet?.key.toBase58()
      ? terms
      : null;

  useEffect(() => {
    if (!paidAddress || !paidWallet || !board) return;
    let active = true;
    const address = new PublicKey(paidAddress);
    const { program, key } = paidWallet;
    Promise.all([
      verifyGameDayFixture(program, address, board.fixture),
      gameDayAccounts(program).gameDayEntry.fetchNullable(
        gameDayEntry(program, address, key),
      ),
    ])
      .then(([fixture, entry]) => {
        if (active) {
          setTerms({
            key: paidAddress,
            wallet: key.toBase58(),
            mint: fixture.mint,
            fee: fixture.winnerFeeBps,
            entry,
          });
          setTermsError("");
        }
      })
      .catch((error: Error) => {
        if (active) setTermsError(error.message);
      });
    return () => {
      active = false;
    };
    // Fixture terms are pinned on chain. Reload only on wallet/action changes.
  }, [paidAddress, paidWallet, revision]);

  async function paidAction(action: "refund" | "settle") {
    if (!paidWallet || !paidTerms || !paidAddress || busy) return;
    const { program, key } = paidWallet;
    const fixture = new PublicKey(paidAddress);
    setBusy(true);
    setActionError("");
    try {
      if (action === "refund") {
        await refundPaidGameDay(
          program,
          key,
          fixture,
          paidTerms.mint,
          gameDayEntry(program, fixture, key),
          key,
        );
      } else if (mine?.settlement) {
        const { address, left, right } = mine.settlement;
        await settlePaidGameDay(
          program,
          key,
          fixture,
          paidTerms.mint,
          new PublicKey(address),
          new PublicKey(left),
          new PublicKey(right),
        );
      }
      setRevision((value) => value + 1);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !board?.signedIn ||
      busy ||
      (challenge && !canAccept) ||
      (!mine && !valid)
    )
      return;
    setBusy(true);
    setActionError("");
    try {
      const entry = {
        fixture: id,
        players: mine?.players ?? players,
        captain: mine?.captain ?? captain,
        name: mine?.name ?? name,
      };
      if (paidAddress) {
        if (!paidTerms || !paidWallet || !walletMatches)
          throw new Error("Sign in with the connected Solana wallet.");
        const { program, key } = paidWallet;
        const fixture = new PublicKey(paidAddress);
        let funded = mine?.paid_entry ? new PublicKey(mine.paid_entry) : null;
        if (!funded) {
          const target =
            selected?.paid_owner ??
            (mode === "friend"
              ? (
                  await request<{ wallet: string }>({
                    action: "friend_wallet",
                    username: friend,
                  })
                ).wallet
              : null);
          const draw = selected ? false : mode === "pool" || autoMatch;
          funded = await fundGameDay(program, {
            fixture,
            mint: paidTerms.mint,
            owner: key,
            tier: stakeTier,
            hash: await lineupCommitment(
              entry.name,
              entry.players,
              entry.captain,
            ),
            ...lineupSlots(starters, entry.players, entry.captain),
            feeBps: paidTerms.fee,
            invitee: target ? new PublicKey(target) : null,
            autoMatch: draw,
          });
          setTerms({
            ...paidTerms,
            entry:
              await gameDayAccounts(program).gameDayEntry.fetchNullable(funded),
          });
          await publishPaidEntry({
            action: "enter",
            ...entry,
            mode,
            friend,
            auto_match: draw,
            paid_entry: funded.toBase58(),
            tier: stakeTier,
            response_to: selected?.id,
          });
        }
        if (selected?.paid_entry) {
          await pairPaidGameDay(
            program,
            key,
            fixture,
            new PublicKey(selected.paid_entry),
            funded,
          );
        }
      } else {
        await request(
          challenge
            ? { action: "accept", ...entry, challenge }
            : {
                action: "enter",
                ...entry,
                mode,
                friend,
                auto_match: autoMatch,
              },
        );
      }
      setChallenge(null);
      setRevision((value) => value + 1);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function toggle(player: Player) {
    if (players.includes(player.id)) {
      setPlayers(players.filter((id) => id !== player.id));
      if (captain === player.id) setCaptain("");
    } else if (canAdd(players, player, starters)) {
      setPlayers([...players, player.id]);
    }
  }

  if (!board)
    return (
      <p role={readError ? "alert" : "status"}>
        {readError || "Loading teams…"}
      </p>
    );
  const open = board.fixture.open;
  const expiry =
    board.fixture.kickoff + (paidTerms?.entry?.autoMatch ? 15 * 60_000 : 0);
  const canRefund =
    paidTerms?.entry &&
    !paidTerms.entry.matchup &&
    !paidTerms.entry.refunded &&
    (open || Date.now() >= expiry);
  const result = mine?.settlement;
  const canSettle =
    result &&
    !result.outcome &&
    (result.proposal
      ? Date.now() >= Number(result.proposal.proposedAt) * 1000 + 15 * 60_000
      : Date.now() >= board.fixture.kickoff + 7 * 24 * 60 * 60_000);
  return (
    <div className="gd-live-grid gd-contests">
      <article className="ui-card gd-fixture" id="gd-team-entry">
        <h2>{board.fixture.title}</h2>
        <p>
          {open ? "Entries lock at kickoff" : "Entries closed"} ·{" "}
          {new Date(board.fixture.kickoff).toLocaleString()}
        </p>
        {paidAddress && (
          <p>
            Solana · USDC entry
            {paidTerms && ` · ${paidTerms.fee / 100}% fee on the winning pot`}
            {board.fixture.paidRulesUri && (
              <>
                {" "}
                ·{" "}
                <a
                  href={board.fixture.paidRulesUri}
                  target="_blank"
                  rel="noreferrer"
                >
                  Contest rules
                </a>
              </>
            )}
          </p>
        )}
        <FixtureArchives archives={board.fixture.archives} />
        {paidAddress && !walletMatches && (
          <p>Connect and sign in with a Solana wallet to enter a paid tier.</p>
        )}
        {termsError && <p role="alert">{termsError}</p>}
        {canRefund && (
          <button
            type="button"
            className="ui-btn"
            disabled={busy}
            onClick={() => void paidAction("refund")}
          >
            Refund unmatched stake
          </button>
        )}
        {canSettle && paidWallet && (
          <button
            type="button"
            className="ui-btn"
            disabled={busy}
            onClick={() => void paidAction("settle")}
          >
            Finalize payout
          </button>
        )}
        {result && (
          <PaidResult result={result} entry={mine?.paid_entry ?? null} />
        )}
        {readError && <p role="alert">{readError}</p>}
        {actionError && <p role="alert">{actionError}</p>}
        {mine && (
          <>
            <h3>{mine.name}</h3>
            <p role="status">
              {
                {
                  waiting: open
                    ? "Waiting for an opponent"
                    : "Kickoff draw pending",
                  matched: "Matched",
                  bye: "Bye · no opponent was available",
                  expired: mine.paid_entry
                    ? "Unmatched stake refunded"
                    : "Invitation expired",
                }[mine.status]
              }
              {mine.opponent && ` · vs ${mine.opponent.name}`}
            </p>
            {mine.opponent && !paidAddress && (
              <MatchResult
                team={mine}
                opponent={mine.opponent}
                score={board.fixture.score}
              />
            )}
            {open && mine.status === "waiting" && mine.mode === "link" && (
              <label className="gd-contest-link">
                Share this challenge{" "}
                <input
                  readOnly
                  value={`${window.location.origin}/gameday/team?${new URLSearchParams({ fixture: id })}#${new URLSearchParams({ invite: mine.id })}`}
                  onFocus={(event) => event.target.select()}
                />
              </label>
            )}
          </>
        )}
        {open && !board.signedIn && (
          <p>Sign in from your wallet menu to enter or accept a challenge.</p>
        )}
        {open &&
          board.signedIn &&
          (!paidAddress || walletMatches) &&
          (!mine || canAccept) && (
            <form className="gd-contest-form" onSubmit={submit}>
              {paidAddress && (
                <label>
                  Entry stake{" "}
                  <select
                    value={stakeTier}
                    disabled={Boolean(selected || mine)}
                    onChange={(event) =>
                      setTier(event.target.value as GameDayTier)
                    }
                  >
                    {Object.entries(GAME_DAY_STAKE).map(([key, stake]) => (
                      <option key={key} value={key}>
                        ${stake} USDC
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!mine && (
                <>
                  <label>
                    Team name{" "}
                    <input
                      required
                      value={name}
                      maxLength={40}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                  <p>
                    {players.length}/{TEAM_SIZE} selected · 1 GK, 4–5 DEF, 3–4
                    MID, 2–3 FWD
                  </p>
                  <div className="gd-contest-lineup">
                    {POSITIONS.map((position) => (
                      <fieldset key={position}>
                        <legend>{position}</legend>
                        {starters
                          .filter((player) => player.position === position)
                          .map((player) => {
                            const checked = players.includes(player.id);
                            return (
                              <div key={player.id}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggle(player)}
                                    disabled={
                                      !checked &&
                                      !canAdd(players, player, starters)
                                    }
                                  />{" "}
                                  {player.name} · {player.club}
                                </label>
                              </div>
                            );
                          })}
                      </fieldset>
                    ))}
                  </div>
                  <label>
                    Captain{" "}
                    <select
                      required
                      value={captain}
                      onChange={(event) => setCaptain(event.target.value)}
                    >
                      <option value="">Choose a captain</option>
                      {starters
                        .filter((player) => players.includes(player.id))
                        .map((player) => (
                          <option key={player.id} value={player.id}>
                            {player.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </>
              )}
              {selected ? (
                <p>
                  Challenge {selected.name}{" "}
                  <button
                    type="button"
                    className="ui-btn"
                    onClick={() => setChallenge(null)}
                  >
                    Clear
                  </button>
                </p>
              ) : (
                <>
                  {challenge && (
                    <p role="status">
                      This challenge is unavailable.{" "}
                      <button type="button" onClick={() => setChallenge(null)}>
                        Enter without it
                      </button>
                    </p>
                  )}
                  <div>
                    <label>
                      Entry type{" "}
                      <select
                        value={mode}
                        onChange={(event) =>
                          setMode(event.target.value as Team["mode"])
                        }
                      >
                        <option value="pool">Public pool</option>
                        <option value="link">
                          Share an open challenge link
                        </option>
                        <option value="friend">Challenge a friend</option>
                      </select>
                    </label>
                  </div>
                  {mode === "friend" && (
                    <div>
                      <label>
                        Friend’s Outcomia username{" "}
                        <input
                          required
                          maxLength={21}
                          value={friend}
                          onChange={(event) => setFriend(event.target.value)}
                        />
                      </label>
                    </div>
                  )}
                  {mode !== "pool" && (
                    <div>
                      <label>
                        <input
                          type="checkbox"
                          checked={autoMatch}
                          onChange={(event) =>
                            setAutoMatch(event.target.checked)
                          }
                        />{" "}
                        Enter the kickoff draw if unanswered
                      </label>
                    </div>
                  )}
                </>
              )}
              <button
                className="ui-btn ui-btn-primary"
                disabled={
                  busy ||
                  Boolean(
                    paidAddress && (!paidTerms || paidTerms.entry?.refunded),
                  ) ||
                  (mine ? !canAccept : !valid) ||
                  Boolean(challenge && !selected)
                }
              >
                {busy
                  ? "Saving…"
                  : paidAddress && !mine
                    ? `Review ${GAME_DAY_STAKE[stakeTier]} USDC entry`
                    : selected
                      ? "Accept challenge"
                      : mode === "pool"
                        ? "Join public pool"
                        : mode === "friend"
                          ? "Create friend challenge"
                          : "Create open link"}
              </button>
            </form>
          )}
      </article>
      <article className="ui-card gd-fixture">
        <h2>Available teams</h2>
        <p>
          At kickoff, teams in the draw are paired at random. If one team
          remains, it receives a bye.
        </p>
        {available.length === 0 && <p>No challenges available.</p>}
        {available.map((team) => (
          <div key={team.id} className="gd-fixture-market">
            <div>
              <strong>
                {team.name}
                {team.tier && ` · ${GAME_DAY_STAKE[team.tier]} USDC`}
              </strong>
              {team.mode === "friend" && <p>Invited you directly</p>}
              <details>
                <summary>View lineup</summary>
                <ul>
                  {starters
                    .filter((player) => team.players.includes(player.id))
                    .map((player) => (
                      <li key={player.id}>
                        {player.name}
                        {player.id === team.captain ? " (captain)" : ""}
                      </li>
                    ))}
                </ul>
              </details>
            </div>
            {board.signedIn &&
              (!paidAddress || walletMatches) &&
              (!mine ||
                (mine.status === "waiting" && mine.tier === team.tier)) && (
                <button
                  type="button"
                  className="ui-btn"
                  aria-pressed={team.id === challenge}
                  onClick={() => {
                    setChallenge(team.id);
                    document
                      .getElementById("gd-team-entry")
                      ?.scrollIntoView({ block: "nearest" });
                  }}
                >
                  Challenge
                </button>
              )}
          </div>
        ))}
        {(pages.length > 1 || board.next) && (
          <nav aria-label="Available team pages" className="ui-actions">
            <button
              type="button"
              className="ui-btn"
              disabled={busy || pages.length === 1}
              onClick={() => {
                setChallenge(null);
                setPages(pages.slice(0, -1));
              }}
            >
              Previous
            </button>
            <button
              type="button"
              className="ui-btn"
              disabled={busy || !board.next}
              onClick={() => {
                if (!board.next) return;
                setChallenge(null);
                setPages([...pages, board.next]);
              }}
            >
              Next
            </button>
          </nav>
        )}
      </article>
    </div>
  );
}

function FixtureArchives({
  archives,
}: {
  archives: Board["fixture"]["archives"];
}) {
  const { t } = useI18n();
  const labels = {
    kickoff: "Kickoff team snapshot",
    result: "Final result archive",
  } as const;
  const links = (["kickoff", "result"] as const).flatMap((kind) => {
    const archive = archives?.[kind];
    if (!archive || !ARWEAVE_ID.test(archive.id)) return [];
    return [
      <a
        key={kind}
        href={`https://turbo-gateway.com/raw/${archive.id}`}
        target="_blank"
        rel="noreferrer"
      >
        {t(labels[kind])}
      </a>,
    ];
  });
  return links.length > 0 ? (
    <div className="ui-actions gd-note">{links}</div>
  ) : null;
}

function MatchResult({
  team,
  opponent,
  score,
}: {
  team: Team;
  opponent: NonNullable<Team["opponent"]>;
  score: MatchScore | null;
}) {
  if (!score) return <p>Waiting for match stats.</p>;
  if (score.state === "void") return <p>This matchup was voided.</p>;
  const yours = lineupScore(team, score);
  const theirs = lineupScore(opponent, score);
  const result =
    yours === theirs ? "Draw" : yours > theirs ? "You won" : "You lost";
  return (
    <p aria-live="polite">
      {score.state === "final" ? result : "Provisional points"} · {yours}–
      {theirs}
    </p>
  );
}

function PaidResult({
  result,
  entry,
}: {
  result: NonNullable<Team["settlement"]>;
  entry: string | null;
}) {
  if (!result.outcome)
    return (
      <p>
        {result.proposal
          ? "Result under on-chain review"
          : "Awaiting on-chain result"}
      </p>
    );
  if ("invalid" in result.outcome) return <p>Draw or void · stake refunded</p>;
  const winner = "yes" in result.outcome ? result.left : result.right;
  return (
    <p>
      {winner === entry
        ? "You won · prize credited to your shared wallet"
        : "You lost · payout settled"}
    </p>
  );
}
