"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  canAdd,
  POSITIONS,
  TEAM_SIZE,
  teamIssues,
  type Player,
} from "../../lib/team-pick";
import { lineupScore, type MatchScore } from "../../lib/gameday-scoring";
import { useWalletSession } from "../wallet-session-provider";

type Fixture = { id: string; title: string; kickoff: number };
type Team = {
  id: string;
  name: string;
  players: string[];
  captain: string;
  mode: "pool" | "link" | "friend" | "response";
  status: "waiting" | "matched" | "bye" | "expired";
  mine: boolean;
  opponent: Pick<Team, "name" | "players" | "captain"> | null;
};
type Board = {
  fixture: Fixture & {
    open: boolean;
    starters: Player[];
    score: MatchScore | null;
  };
  teams: Team[];
  signedIn: boolean;
  next: string | null;
};

async function request<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/indexer/gameday/teams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error ?? "GameDay teams are unavailable.");
  }
  return response.json();
}

/** Load the live contest separately from the existing fictional replay. */
export function TeamContests() {
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [fixture, setFixture] = useState("");
  const [invite, setInvite] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(window.location.search);
    setFixture(params.get("fixture") ?? "");
    setInvite(new URLSearchParams(window.location.hash.slice(1)).get("invite"));
    request<{ fixtures: Fixture[] }>({ action: "fixtures" }, controller.signal)
      .then(({ fixtures }) => {
        setFixtures(fixtures);
        setFixture(
          (current) =>
            current ||
            fixtures.find((item) => item.kickoff > Date.now())?.id ||
            fixtures[0]?.id ||
            "",
        );
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setReady(true);
      });
    return () => controller.abort();
  }, []);

  return (
    <section className="gd-section" aria-labelledby="gd-contests-title">
      <h1 className="gd-title" id="gd-contests-title">
        Pick your matchday XI
      </h1>
      <p>
        Choose 11 confirmed starters and a captain. Join the pool, share an open
        link, or invite a friend by username.
      </p>
      {fixtures.length > 0 && (
        <label>
          Fixture{" "}
          <select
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
      {ready && !fixture && !error && (
        <p>No fixtures with confirmed lineups are available yet.</p>
      )}
      {fixture && <FixtureContest key={fixture} id={fixture} invite={invite} />}
    </section>
  );
}

function FixtureContest({ id, invite }: { id: string; invite: string | null }) {
  const session = useWalletSession();
  const viewer = session?.user?.id;
  const [snapshot, setSnapshot] = useState<{
    viewer: string | undefined;
    after: string | null;
    board: Board;
  } | null>(null);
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
  const canAccept = Boolean(selected && (!mine || mine.status === "waiting"));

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
      await request(
        challenge
          ? { action: "accept", ...entry, challenge }
          : { action: "enter", ...entry, mode, friend, auto_match: autoMatch },
      );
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
  return (
    <div className="gd-live-grid gd-contests">
      <article className="ui-card gd-fixture" id="gd-team-entry">
        <h2>{board.fixture.title}</h2>
        <p>
          {open ? "Entries lock at kickoff" : "Entries closed"} ·{" "}
          {new Date(board.fixture.kickoff).toLocaleString()}
        </p>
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
                  expired: "Invitation expired",
                }[mine.status]
              }
              {mine.opponent && ` · vs ${mine.opponent.name}`}
            </p>
            {mine.opponent && (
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
        {open && board.signedIn && (!mine || canAccept) && (
          <form className="gd-contest-form" onSubmit={submit}>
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
                      <option value="link">Share an open challenge link</option>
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
                        onChange={(event) => setAutoMatch(event.target.checked)}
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
                (mine ? !canAccept : !valid) ||
                Boolean(challenge && !selected)
              }
            >
              {busy
                ? "Saving…"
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
              <strong>{team.name}</strong>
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
            {board.signedIn && (!mine || mine.status === "waiting") && (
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
