"use client";
/** GameDay team picks (coming soon): pick 11 of the 22 confirmed starters,
 * name a captain, post the team or challenge a friend, then follow the points.
 * A preview: nothing is sent, nothing is staked, and only this browser keeps
 * a posted team. */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import { useReveal } from "../ui/use-reveal";
import { TeamContests } from "./team-contests";
import { GameDayTabs } from "./gameday-tabs";
import { DEMO_CLUBS } from "../../lib/gameday";
import {
  CAPTAIN_MULTIPLIER,
  DEMO_EVENTS,
  DEMO_LINEUPS,
  DEMO_POSTED,
  LINEUP_LEAD_MINUTES,
  POINTS,
  POSITION_LIMITS,
  POSITIONS,
  TEAM_SIZE,
  canAdd,
  countPositions,
  formationLabel,
  teamIssues,
  teamPoints,
  type Player,
  type Position,
  type PostedTeam,
} from "../../lib/team-pick";

const POSITION_NAMES: Record<Position, string> = {
  GK: "Goalkeeper",
  DEF: "Defenders",
  MID: "Midfielders",
  FWD: "Forwards",
};
const byId = (id: string) => DEMO_LINEUPS.find((p) => p.id === id)!;
const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A random legal team: 1 keeper, then a random formation within the limits. */
function autoPick(): { ids: string[]; captain: string } {
  const shapes = [
    [4, 4, 2],
    [4, 3, 3],
    [5, 3, 2],
    [3, 4, 3],
    [5, 4, 1],
    [4, 5, 1],
  ].filter(
    ([d, m, f]) =>
      d >= POSITION_LIMITS.DEF.min &&
      d <= POSITION_LIMITS.DEF.max &&
      m >= POSITION_LIMITS.MID.min &&
      m <= POSITION_LIMITS.MID.max &&
      f >= POSITION_LIMITS.FWD.min &&
      f <= POSITION_LIMITS.FWD.max,
  );
  const [d, m, f] = shapes[Math.floor(Math.random() * shapes.length)];
  const take = (position: Position, n: number) =>
    DEMO_LINEUPS.filter((p) => p.position === position)
      .sort(() => Math.random() - 0.5)
      .slice(0, n)
      .map((p) => p.id);
  const ids = [
    ...take("GK", 1),
    ...take("DEF", d),
    ...take("MID", m),
    ...take("FWD", f),
  ];
  const attackers = ids.filter((id) => byId(id).position !== "GK");
  return {
    ids,
    captain: attackers[Math.floor(Math.random() * attackers.length)],
  };
}

// ---------------------------------------------------------------------------
// How it works: four steps that play on their own.

const STEPS = [
  {
    title: "Lineups confirmed",
    body: "About an hour before kickoff both clubs confirm their starting 11. Team picks open.",
  },
  {
    title: "Pick 11 and a captain",
    body: "Choose from the 22 starters in a legal formation. Your captain scores double.",
  },
  {
    title: "Post it or call a friend",
    body: "Post your team for anyone to answer, or send a challenge link. Both sides stake the same.",
  },
  {
    title: "Follow the points",
    body: "Goals, assists, saves and clean sheets score points live. The higher total takes the pot.",
  },
] as const;

function HowItWorks() {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || reducedMotion()) return;
    const timer = setInterval(
      () => setStep((s) => (s + 1) % STEPS.length),
      3600,
    );
    return () => clearInterval(timer);
  }, [paused]);
  return (
    <section
      className="gd-section gd-tp-how"
      aria-labelledby="gd-tp-how-title"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      data-reveal
    >
      <div className="gd-section-head">
        <h2 id="gd-tp-how-title" className="ui-h2">
          {t("How team picks will work")}
        </h2>
      </div>
      <div className="gd-tp-how-grid">
        <ol className="gd-tp-steps">
          {STEPS.map((s, i) => (
            <li key={s.title} data-active={i === step || undefined}>
              <button
                type="button"
                onClick={() => setStep(i)}
                aria-current={i === step ? "step" : undefined}
              >
                <span className="gd-tp-step-n">{i + 1}</span>
                <span>
                  <strong>{t(s.title)}</strong>
                  <span>{t(s.body)}</span>
                </span>
              </button>
              {i === step && !paused && <span className="gd-tp-step-bar" />}
            </li>
          ))}
        </ol>
        <div className="gd-tp-stage" data-step={step} aria-hidden="true">
          <StepArt step={step} />
        </div>
      </div>
    </section>
  );
}

function StepArt({ step }: { step: number }) {
  const { t } = useI18n();
  const demo = DEMO_POSTED[0];
  if (step === 0)
    return (
      <div className="gd-tp-art gd-tp-art-lineups" key="a0">
        <span className="gd-tp-art-clock">−{LINEUP_LEAD_MINUTES}:00</span>
        {(["home", "away"] as const).map((club) => (
          <ul key={club} data-club={club}>
            <li className="gd-tp-art-club">{DEMO_CLUBS[club].name}</li>
            {DEMO_LINEUPS.filter((p) => p.club === club).map((p, i) => (
              <li key={p.id} style={{ "--i": i } as CSSProperties}>
                <b>{p.number}</b> {p.name}
              </li>
            ))}
          </ul>
        ))}
      </div>
    );
  if (step === 1)
    return (
      <div className="gd-tp-art" key="a1">
        <MiniPitch ids={demo.players} captain={demo.captain} animate />
      </div>
    );
  if (step === 2)
    return (
      <div className="gd-tp-art gd-tp-art-vs" key="a2">
        <div className="gd-tp-vs-card" data-side="a">
          <strong>{t("Your team")}</strong>
          <span>
            4-4-2 · {t("Captain")} {byId(demo.captain).name}
          </span>
          <span className="gd-tp-stake">25 tUSDC</span>
        </div>
        <span className="gd-tp-vs">VS</span>
        <div className="gd-tp-vs-card" data-side="b">
          <strong>@friend</strong>
          <span>
            5-3-2 · {t("Captain")} {byId(DEMO_POSTED[1].captain).name}
          </span>
          <span className="gd-tp-stake">25 tUSDC</span>
        </div>
        <span className="gd-tp-link">outcomia.xyz/t/9f3k…</span>
      </div>
    );
  return (
    <div className="gd-tp-art" key="a3">
      <Replay a={DEMO_POSTED[0]} b={DEMO_POSTED[1]} autoplay compact />
    </div>
  );
}

/** Picked players on a pitch, by line. */
function MiniPitch({
  ids,
  captain,
  animate,
  onCaptain,
}: {
  ids: readonly string[];
  captain: string | null;
  animate?: boolean;
  onCaptain?: (id: string) => void;
}) {
  const { t } = useI18n();
  const rows: Position[] = ["FWD", "MID", "DEF", "GK"];
  let order = 0;
  return (
    <div className="gd-tp-pitch" data-animate={animate || undefined}>
      <svg
        className="gd-tp-lines"
        viewBox="0 0 100 140"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <rect x="3" y="3" width="94" height="134" />
        <path d="M3 70H97" />
        <circle cx="50" cy="70" r="11" />
        <rect x="27" y="117" width="46" height="20" />
        <rect x="27" y="3" width="46" height="20" />
      </svg>
      {rows.map((position) => {
        const line = ids.map(byId).filter((p) => p.position === position);
        return (
          <div key={position} className="gd-tp-line" data-position={position}>
            {line.length === 0 ? (
              <span className="gd-tp-empty">{t(POSITION_NAMES[position])}</span>
            ) : (
              line.map((p) => {
                const i = order++;
                const isCaptain = p.id === captain;
                const token = (
                  <>
                    <span className="gd-tp-shirt" data-club={p.club}>
                      {p.number}
                      {isCaptain && <span className="gd-tp-armband">C</span>}
                    </span>
                    <span className="gd-tp-name">
                      {p.name.split(" ").at(-1)}
                    </span>
                  </>
                );
                return onCaptain ? (
                  <button
                    key={p.id}
                    type="button"
                    className="gd-tp-token"
                    style={{ "--i": i } as CSSProperties}
                    aria-pressed={isCaptain}
                    aria-label={t("Make {value0} captain", { value0: p.name })}
                    onClick={() => onCaptain(p.id)}
                  >
                    {token}
                  </button>
                ) : (
                  <span
                    key={p.id}
                    className="gd-tp-token"
                    style={{ "--i": i } as CSSProperties}
                  >
                    {token}
                  </span>
                );
              })
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Head to head: the demo match replayed minute by minute.

function Replay({
  a,
  b,
  autoplay,
  compact,
  aLabel,
}: {
  a: PostedTeam;
  b: PostedTeam;
  autoplay?: boolean;
  compact?: boolean;
  aLabel?: string;
}) {
  const { t } = useI18n();
  const [minute, setMinute] = useState(reducedMotion() ? 90 : 0);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (reducedMotion()) {
      setMinute(90);
      return;
    }
    setMinute(0);
    const timer = setInterval(
      () =>
        setMinute((m) => {
          if (m >= 90) {
            clearInterval(timer);
            return 90;
          }
          return m + 1;
        }),
      compact ? 30 : 55,
    );
    return () => clearInterval(timer);
  }, [run, compact]);
  const ap = teamPoints(a.players, a.captain, DEMO_EVENTS, minute);
  const bp = teamPoints(b.players, b.captain, DEMO_EVENTS, minute);
  const done = minute >= 90;
  const feed = DEMO_EVENTS.filter((e) => e.minute <= minute).slice(
    compact ? -2 : -4,
  );
  const home = DEMO_EVENTS.filter(
    (e) =>
      e.kind === "goal" && e.minute <= minute && e.player.startsWith("home"),
  ).length;
  const away = DEMO_EVENTS.filter(
    (e) =>
      e.kind === "goal" && e.minute <= minute && e.player.startsWith("away"),
  ).length;
  const winner = done ? (ap > bp ? "a" : bp > ap ? "b" : "tie") : null;
  void autoplay;
  return (
    <div className="gd-tp-replay" data-compact={compact || undefined}>
      <div className="gd-tp-score">
        <span>{DEMO_CLUBS.home.short}</span>
        <b>
          {home}–{away}
        </b>
        <span>{DEMO_CLUBS.away.short}</span>
        <span className="gd-tp-minute">{done ? t("FT") : `${minute}′`}</span>
      </div>
      <span
        className="gd-tp-progress"
        style={{ "--p": minute / 90 } as CSSProperties}
      />
      <div className="gd-tp-totals">
        {(
          [
            ["a", aLabel ?? a.owner, ap],
            ["b", b.owner, bp],
          ] as const
        ).map(([side, label, points]) => (
          <div key={side} data-win={winner === side || undefined}>
            <span>{label}</span>
            <strong>{points}</strong>
            <span>{t("points")}</span>
          </div>
        ))}
      </div>
      <ul className="gd-tp-feed">
        {feed.map((e) => (
          <li key={`${e.minute}-${e.kind}-${e.player}`}>
            <b>{e.minute}′</b>{" "}
            {e.kind === "goal"
              ? t("Goal: {value0}", { value0: byId(e.player).name })
              : e.kind === "save"
                ? t("Save: {value0}", { value0: byId(e.player).name })
                : t("Booking: {value0}", { value0: byId(e.player).name })}
          </li>
        ))}
      </ul>
      {done && (
        <p className="gd-tp-verdict" role="status">
          {winner === "tie"
            ? t("Level on points: both stakes are returned.")
            : t("{value0} takes the pot.", {
                value0: winner === "a" ? (aLabel ?? a.owner) : b.owner,
              })}
          {!compact && (
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={() => setRun((r) => r + 1)}
            >
              {t("Replay")}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Builder, board and rules.

const STORE = "outcomia.gameday.team-preview";

function Builder({ onPost }: { onPost: (team: PostedTeam) => void }) {
  const { t } = useI18n();
  const [ids, setIds] = useState<string[]>([]);
  const [captain, setCaptain] = useState<string | null>(null);
  const [friend, setFriend] = useState(false);
  const issues = teamIssues(ids, captain);
  const counts = countPositions(ids.map(byId));
  const valid = issues.length === 0;

  function toggle(p: Player) {
    if (ids.includes(p.id)) {
      setIds(ids.filter((id) => id !== p.id));
      if (captain === p.id) setCaptain(null);
    } else if (canAdd(ids, p)) setIds([...ids, p.id]);
  }
  const issueText = (i: (typeof issues)[number]) =>
    i.kind === "size"
      ? t("Pick {value0} players ({value1} so far).", {
          value0: TEAM_SIZE,
          value1: i.count,
        })
      : i.kind === "position"
        ? t("{value0}: {value1} to {value2} ({value3} so far).", {
            value0: t(POSITION_NAMES[i.position]),
            value1: POSITION_LIMITS[i.position].min,
            value2: POSITION_LIMITS[i.position].max,
            value3: i.count,
          })
        : i.kind === "captain"
          ? t("Tap a player on the pitch to make them captain.")
          : t("Unknown player.");

  return (
    <section
      id="gd-tp-build"
      className="gd-section"
      aria-labelledby="gd-tp-build-title"
      data-reveal
    >
      <div className="gd-section-head">
        <h2 id="gd-tp-build-title" className="ui-h2">
          {t("Build your team")}
        </h2>
        <p className="ui-lead">
          {t(
            "{value0} vs {value1}: the confirmed starters. Pick 11, then tap one to make them captain.",
            {
              value0: DEMO_CLUBS.home.name,
              value1: DEMO_CLUBS.away.name,
            },
          )}
        </p>
      </div>
      <div className="gd-tp-build">
        <div className="gd-tp-pool">
          {(["home", "away"] as const).map((club) => (
            <div key={club} className="gd-tp-club" data-club={club}>
              <h3>{DEMO_CLUBS[club].name}</h3>
              {POSITIONS.map((position) => (
                <div key={position} className="gd-tp-group">
                  <span className="gd-tp-group-label">
                    {t(POSITION_NAMES[position])}
                  </span>
                  {DEMO_LINEUPS.filter(
                    (p) => p.club === club && p.position === position,
                  ).map((p) => {
                    const picked = ids.includes(p.id);
                    const blocked = !picked && !canAdd(ids, p);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className="gd-tp-pick"
                        aria-pressed={picked}
                        aria-disabled={blocked}
                        onClick={() => toggle(p)}
                      >
                        <b>{p.number}</b>
                        <span>{p.name}</span>
                        <span className="gd-tp-pos">{p.position}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="gd-tp-team">
          <div className="gd-tp-team-head">
            <strong>
              {ids.length === TEAM_SIZE
                ? formationLabel(counts)
                : `${ids.length}/${TEAM_SIZE}`}
            </strong>
            <span className="gd-tp-counts">
              {POSITIONS.map((p) => (
                <span
                  key={p}
                  data-ok={
                    counts[p] >= POSITION_LIMITS[p].min &&
                    counts[p] <= POSITION_LIMITS[p].max
                      ? ""
                      : undefined
                  }
                >
                  {p} {counts[p]}
                </span>
              ))}
            </span>
          </div>
          <MiniPitch
            ids={ids}
            captain={captain}
            onCaptain={(id) => setCaptain(id)}
          />
          <ul className="gd-tp-issues" aria-live="polite">
            {valid ? (
              <li data-ok="">
                {t("Legal team. Captain: {value0}.", {
                  value0: byId(captain!).name,
                })}
              </li>
            ) : (
              issues.map((i, n) => <li key={n}>{issueText(i)}</li>)
            )}
          </ul>
          <div className="ui-actions">
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              aria-disabled={!valid}
              onClick={() => {
                if (!valid) return;
                onPost({
                  id: "you",
                  owner: t("You"),
                  name: t("My XI"),
                  players: ids,
                  captain: captain!,
                  stake: 25,
                });
              }}
            >
              {t("Post team (preview)")}
            </button>
            <button
              type="button"
              className="ui-btn"
              aria-disabled={!valid}
              onClick={() => valid && setFriend(true)}
            >
              {t("Challenge a friend")}
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-ghost"
              onClick={() => {
                const pick = autoPick();
                setIds(pick.ids);
                setCaptain(pick.captain);
              }}
            >
              {t("Auto-pick")}
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-ghost"
              onClick={() => {
                setIds([]);
                setCaptain(null);
              }}
            >
              {t("Clear")}
            </button>
          </div>
          {friend && valid && (
            <div className="gd-tp-friend" role="status">
              <strong>{t("Challenge link (preview)")}</strong>
              <code>
                outcomia.xyz/t/{ids.length}
                {captain?.replace("-", "")}
              </code>
              <span>
                {t(
                  "At launch your friend opens this link, picks their own 11 from the same lineups and matches your stake. Links stop working at kickoff.",
                )}
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Board({ mine }: { mine: PostedTeam | null }) {
  const { t } = useI18n();
  const [against, setAgainst] = useState<PostedTeam | null>(null);
  const board = useMemo(
    () => (mine ? [mine, ...DEMO_POSTED] : [...DEMO_POSTED]),
    [mine],
  );
  const replay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (against)
      replay.current?.scrollIntoView({
        behavior: reducedMotion() ? "auto" : "smooth",
        block: "nearest",
      });
  }, [against]);
  return (
    <section
      className="gd-section"
      aria-labelledby="gd-tp-board-title"
      data-reveal
    >
      <div className="gd-section-head">
        <h2 id="gd-tp-board-title" className="ui-h2">
          {t("Open teams")}
        </h2>
        <p className="ui-lead">
          {t(
            "Teams waiting for an opponent. Answer one with your own 11 at the same stake.",
          )}
        </p>
      </div>
      <div className="gd-tp-board">
        {board.map((team) => {
          const counts = countPositions(team.players.map(byId));
          const own = team.id === "you";
          return (
            <article
              key={team.id}
              className="gd-tp-card"
              data-own={own || undefined}
            >
              <header>
                <strong>{team.name}</strong>
                <span>{own ? t("You") : `@${team.owner}`}</span>
              </header>
              <MiniPitch ids={team.players} captain={team.captain} />
              <dl>
                <div>
                  <dt>{t("Formation")}</dt>
                  <dd>{formationLabel(counts)}</dd>
                </div>
                <div>
                  <dt>{t("Captain")}</dt>
                  <dd>{byId(team.captain).name}</dd>
                </div>
                <div>
                  <dt>{t("Stake")}</dt>
                  <dd>{team.stake} tUSDC</dd>
                </div>
              </dl>
              {!own && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  aria-disabled={!mine}
                  title={mine ? undefined : t("Post a team first")}
                  onClick={() => mine && setAgainst(team)}
                >
                  {mine
                    ? t("Challenge with my team")
                    : t("Post a team to challenge")}
                </button>
              )}
            </article>
          );
        })}
      </div>
      {against && mine && (
        <div ref={replay} className="gd-tp-h2h">
          <h3>{t("Head to head: demo match")}</h3>
          <Replay key={against.id} a={mine} b={against} aLabel={t("You")} />
          <p className="gd-note">
            {t("A replay of the invented demo match. Nothing was staked.")}
          </p>
        </div>
      )}
    </section>
  );
}

function Rules() {
  const { t } = useI18n();
  const rows: [string, string][] = [
    [t("Played"), `+${POINTS.played}`],
    [
      t("Goal by a goalkeeper / defender / midfielder / forward"),
      `+${POINTS.goal.GK} / +${POINTS.goal.DEF} / +${POINTS.goal.MID} / +${POINTS.goal.FWD}`,
    ],
    [t("Assist"), `+${POINTS.assist}`],
    [
      t("Clean sheet: goalkeeper or defender / midfielder"),
      `+${POINTS.cleanSheet.GK} / +${POINTS.cleanSheet.MID}`,
    ],
    [t("Save"), `+${POINTS.save}`],
    [t("Yellow / red card"), `${POINTS.yellow} / ${POINTS.red}`],
    [t("Captain"), `×${CAPTAIN_MULTIPLIER}`],
  ];
  return (
    <section
      className="gd-section gd-tp-rules"
      aria-labelledby="gd-tp-rules-title"
      data-reveal
    >
      <div className="gd-section-head">
        <h2 id="gd-tp-rules-title" className="ui-h2">
          {t("Rules")}
        </h2>
      </div>
      <div className="gd-tp-rules-grid">
        <ul>
          <li>
            {t("11 players from the 22 confirmed starters of one match.")}
          </li>
          <li>
            {t(
              "1 goalkeeper, {value0}–{value1} defenders, {value2}–{value3} midfielders and {value4}–{value5} forwards.",
              {
                value0: POSITION_LIMITS.DEF.min,
                value1: POSITION_LIMITS.DEF.max,
                value2: POSITION_LIMITS.MID.min,
                value3: POSITION_LIMITS.MID.max,
                value4: POSITION_LIMITS.FWD.min,
                value5: POSITION_LIMITS.FWD.max,
              },
            )}
          </li>
          <li>{t("One captain, who scores double.")}</li>
          <li>
            {t(
              "Teams open when lineups are confirmed, about an hour before kickoff, and lock at kickoff.",
            )}
          </li>
          <li>
            {t(
              "If a starter drops out before kickoff, their replacement in the lineup takes their place.",
            )}
          </li>
          <li>
            {t(
              "Both sides stake the same amount. The higher total takes both stakes, less the fee; a tie returns them.",
            )}
          </li>
          <li>
            {t(
              "Points are settled from the published match report, with a review window like every market.",
            )}
          </li>
        </ul>
        <table className="gd-tp-points">
          <caption>{t("Points (draft)")}</caption>
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Content() {
  const { t } = useI18n();
  const root = useReveal<HTMLDivElement>();
  const [mine, setMine] = useState<PostedTeam | null>(null);
  useEffect(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem(STORE) ?? "null",
      ) as PostedTeam | null;
      if (saved && teamIssues(saved.players, saved.captain).length === 0)
        setMine(saved);
    } catch {}
  }, []);
  return (
    <div className="gd" ref={root}>
      <GameDayTabs active="team" />
      <TeamContests />
      <details>
        <summary>Try the team-picking demo</summary>
        <div>
          <header className="gd-hero gd-tp-hero">
            <div className="gd-hero-copy">
              <p className="ui-eyebrow">
                {t("Team picks")}{" "}
                <span className="ui-badge ui-badge-accent">{t("Coming soon")}</span>
              </p>
              <h1 className="gd-title">
                {t("Pick your XI. Back it against anyone.")}
              </h1>
              <p className="ui-lead">
                {t(
                  "When the lineups drop, pick 11 of the 22 starters, name a captain and stake on your team. Anyone can answer it, or call out a friend directly.",
                )}
              </p>
              <div className="ui-actions gd-actions">
                <a className="ui-btn ui-btn-primary" href="#gd-tp-build">
                  {t("Try the builder")}
                </a>
              </div>
            </div>
            <div className="gd-hero-art">
              <MiniPitch
                ids={DEMO_POSTED[2].players}
                captain={DEMO_POSTED[2].captain}
                animate
              />
              <p className="gd-note">
                {t(
                  "Draft preview with an invented match. Nothing is staked or sent.",
                )}
              </p>
            </div>
          </header>
          <HowItWorks />
          <Builder
            onPost={(team) => {
              setMine(team);
              try {
                localStorage.setItem(STORE, JSON.stringify(team));
              } catch {}
            }}
          />
          <Board mine={mine} />
          <Rules />
        </div>
      </details>
    </div>
  );
}

export function TeamPickPage() {
  const { chain } = useNetworkWallet();
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell">
          <Content />
        </main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main>
          <Content />
        </main>
      </div>
    </div>
  );
}
