"use client";
/** A looping demo match between two invented teams on an arena's big screen:
 * a question opens, locks, the round plays out on the minimap with a kill
 * feed, and the result settles it. Decorative; it pauses off screen, and with
 * reduced motion it shows one still moment. */
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../preferences-provider";
import {
  ARENA_PHASES,
  ARENA_ROUNDS,
  DEMO_TEAMS,
  MAP_BOX,
  PLAYERS,
  arenaScoreBefore,
  nextArenaStep,
  other,
  playerPath,
  sitePoint,
  type ArenaPhase,
  type ArenaRound,
  type Team,
} from "../../lib/esports";

const vars = (values: Record<string, string | number>) =>
  values as CSSProperties;
const TEAMS: Team[] = ["wolves", "ravens"];

/** Order in which each player falls this round, or undefined. */
function fallOrder(round: ArenaRound, team: Team, i: number) {
  const k = round.kills.findIndex(
    (x) => x.by === other(team) && x.victim === i,
  );
  return k < 0 ? undefined : k;
}

function Emblem({ team }: { team: Team }) {
  return (
    <svg className={`es-emblem es-${team}`} viewBox="0 0 32 32">
      <path d="M16 2l12 6v9c0 7-5 11-12 13C9 28 4 24 4 17V8z" />
      {team === "wolves" ? (
        <path
          className="es-emblem-ink"
          d="M9 11l4 3 3-5 3 5 4-3-2 9-5 4-5-4z"
        />
      ) : (
        <path
          className="es-emblem-ink"
          d="M16 8l6 4v7l-6 4-6-4v-7zM16 12l-2.6 1.6v3l2.6 1.6 2.6-1.6v-3z"
        />
      )}
    </svg>
  );
}

function Minimap({ round, phase }: { round: ArenaRound; phase: ArenaPhase }) {
  const { x, y, w, h } = MAP_BOX;
  const [sx, sy] = sitePoint(round.site);
  const paths = Object.fromEntries(
    TEAMS.map((team) => [
      team,
      PLAYERS[team].map((_, i) => playerPath(team, i, round.site)),
    ]),
  ) as Record<Team, ReturnType<typeof playerPath>[]>;
  return (
    <g className="es-map" data-phase={phase}>
      <rect className="es-map-floor" x={x} y={y} width={w} height={h} rx="6" />
      <path
        className="es-map-grid"
        d={Array.from(
          { length: 11 },
          (_, i) => `M${x + 6 + i * 37.6} ${y + 4}V${y + h - 4}`,
        )
          .concat(
            Array.from(
              { length: 6 },
              (_, i) => `M${x + 4} ${y + 6 + i * 37}H${x + w - 4}`,
            ),
          )
          .join("")}
      />
      {/* Walls of an invented map. */}
      <path
        className="es-map-wall"
        d={`M${x + 140} ${y + 0}v62h34M${x + 210} ${y + 196}v-58h-40M${x + 60} ${y + 104}h70v18M${x + 260} ${y + 74}h70M${x + 330} ${y + 74}v34M${x + 196} ${y + 82}h22v26h-22z`}
      />
      {(["A", "B"] as const).map((site) => {
        const [px, py] = sitePoint(site);
        return (
          <g
            key={site}
            className="es-site"
            data-active={site === round.site || undefined}
          >
            <circle cx={px} cy={py} r="30" />
            <text x={px} y={py + 6}>
              {site}
            </text>
          </g>
        );
      })}
      <circle className="es-site-pulse" cx={sx} cy={sy} r="30" />
      <circle
        className="es-site-pulse es-site-pulse-2"
        cx={sx}
        cy={sy}
        r="30"
      />
      {round.kills.map((kill, k) => {
        const [x1, y1] = paths[kill.by][kill.killer].end;
        const [x2, y2] = paths[other(kill.by)][kill.victim].end;
        return (
          <g key={k} style={vars({ "--k": k })}>
            <path
              className={`es-tracer es-${kill.by}`}
              pathLength={1}
              d={`M${x1} ${y1}L${x2} ${y2}`}
            />
            <path
              className="es-hit"
              d={`M${x2 - 6} ${y2 - 6}l12 12M${x2 + 6} ${y2 - 6}l-12 12`}
            />
          </g>
        );
      })}
      {TEAMS.flatMap((team) =>
        paths[team].map((p, i) => {
          const k = fallOrder(round, team, i);
          return (
            <g
              key={`${team}${i}`}
              className={`es-dot es-${team}`}
              data-out={k === undefined ? undefined : "true"}
              style={vars({
                offsetPath: `path("${p.d}")`,
                "--k": k ?? 0,
                "--i": i,
              })}
            >
              <circle className="es-dot-view" r="13" />
              <circle r="6.5" />
            </g>
          );
        }),
      )}
    </g>
  );
}

function TeamScreen({
  team,
  round,
  x,
}: {
  team: Team;
  round: ArenaRound;
  x: number;
}) {
  return (
    <g className={`es-side es-${team}`}>
      <rect
        className="es-side-frame"
        x={x}
        y="40"
        width="98"
        height="176"
        rx="8"
      />
      <text className="es-side-tag" x={x + 49} y="66">
        {DEMO_TEAMS[team].tag}
      </text>
      {PLAYERS[team].map((name, i) => {
        const k = fallOrder(round, team, i);
        return (
          <g
            key={name}
            className="es-roster"
            data-out={k === undefined ? undefined : "true"}
            style={vars({ "--k": k ?? 0 })}
          >
            <text x={x + 10} y={88 + i * 26}>
              {name}
            </text>
            <rect
              className="es-hp-track"
              x={x + 10}
              y={93 + i * 26}
              width="78"
              height="5"
              rx="2.5"
            />
            <rect
              className="es-hp"
              x={x + 10}
              y={93 + i * 26}
              width="78"
              height="5"
              rx="2.5"
            />
          </g>
        );
      })}
    </g>
  );
}

function Crowd() {
  return (
    <g className="es-crowd">
      {[0, 1, 2].flatMap((row) =>
        Array.from({ length: 26 - row * 2 }, (_, i) => {
          const cx = 14 + i * (28 + row * 2.4) + (row % 2) * 12;
          const cy = 388 + row * 26;
          const stick = (i * 5 + row) % 4 === 0;
          const phone = (i * 3 + row * 2) % 7 === 0;
          return (
            <g key={`${row}-${i}`} style={vars({ "--i": i + row * 3 })}>
              {stick && (
                <path
                  className={`es-stick es-${(i + row) % 2 ? "ravens" : "wolves"}`}
                  d={`M${cx} ${cy - 8}l${i % 2 ? 8 : -8} -26`}
                />
              )}
              {phone && (
                <rect
                  className="es-phone"
                  x={cx + 6}
                  y={cy - 30}
                  width="7"
                  height="11"
                  rx="1.5"
                />
              )}
              <path
                className="es-fan"
                d={`M${cx - 15} ${cy + 30}c0-14 6-22 15-22s15 8 15 22z`}
              />
              <circle className="es-fan" cx={cx} cy={cy - 2} r="8.5" />
            </g>
          );
        }),
      )}
    </g>
  );
}

function Desk({ team, x }: { team: Team; x: number }) {
  return (
    <g className={`es-desk es-${team}`}>
      {Array.from({ length: 5 }, (_, i) => (
        <g key={i} style={vars({ "--i": i })}>
          <circle className="es-gamer" cx={x + 14 + i * 26} cy="282" r="7" />
          <rect
            className="es-monitor"
            x={x + 4 + i * 26}
            y="290"
            width="20"
            height="13"
            rx="2"
          />
        </g>
      ))}
      <rect
        className="es-desk-top"
        x={x}
        y="302"
        width="134"
        height="9"
        rx="3"
      />
    </g>
  );
}

function Pyro({ team }: { team: Team }) {
  return (
    <g className={`es-pyro es-${team}`}>
      {[176, 544].flatMap((x) =>
        Array.from({ length: 9 }, (_, i) => (
          <path
            key={`${x}${i}`}
            className="es-spark"
            style={vars({ "--i": i, "--a": `${(i - 4) * 9}deg` })}
            d={`M${x} 258v-46`}
          />
        )),
      )}
    </g>
  );
}

export function EsportsArena() {
  const { t } = useI18n();
  const id = useId().replace(/:/g, "");
  const root = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<{ round: number; phase: ArenaPhase }>({
    round: 0,
    phase: "buy",
  });
  const [running, setRunning] = useState(false);
  const { round: index, phase } = step;

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStep({ round: 0, phase: "fight" });
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setRunning(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setRunning(entry.isIntersecting),
      { threshold: 0.2 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!running) return;
    const ms = ARENA_PHASES.find(([name]) => name === phase)![1];
    const timer = setTimeout(
      () => setStep((s) => nextArenaStep(s.round, s.phase)),
      ms,
    );
    return () => clearTimeout(timer);
  }, [running, index, phase]);

  const round = ARENA_ROUNDS[index];
  const done = phase === "win";
  const before = arenaScoreBefore(index);
  const score = done ? arenaScoreBefore(index + 1) : before;
  const q = round.question;
  const chips: (Team | "yes" | "no")[] =
    q.kind === "teams" ? ["wolves", "ravens"] : ["yes", "no"];
  const phaseLabel = {
    buy: t("Buy phase"),
    lock: t("Buy phase"),
    fight: t("Live"),
    win: t("Round over"),
  }[phase];

  return (
    <div
      ref={root}
      className="es-arena"
      data-phase={phase}
      data-paused={running ? undefined : "true"}
      role="img"
      aria-label={t(
        "Illustration: a demo esports match between two invented teams. A question opens, locks when the round starts and settles when it ends.",
      )}
    >
      <div className="es-view" aria-hidden="true">
        <svg viewBox="0 0 720 460">
          <defs>
            <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--es-beam)" stopOpacity="0.5" />
              <stop offset="1" stopColor="var(--es-beam)" stopOpacity="0" />
            </linearGradient>
            <radialGradient id={`${id}s`} cx="0.5" cy="0.5" r="0.7">
              <stop offset="0" stopColor="var(--es-stage)" />
              <stop offset="1" stopColor="var(--es-stage)" />
            </radialGradient>
            <clipPath id={`${id}l`}>
              <rect x="120" y="318" width="480" height="20" />
            </clipPath>
          </defs>
          {/* Truss and moving heads. */}
          {[
            [70, "wolves"],
            [250, "ravens"],
            [470, "wolves"],
            [650, "ravens"],
          ].map(([x, team], i) => (
            <g key={String(x)} transform={`translate(${x} 10)`}>
              <path
                className={`es-beam es-${team}`}
                style={vars({ "--i": i })}
                fill={`url(#${id}b)`}
                d="M0 0L-70 330H70Z"
              />
            </g>
          ))}
          <rect className="es-truss" x="0" y="0" width="720" height="12" />
          {Array.from({ length: 12 }, (_, i) => (
            <circle
              key={i}
              className="es-truss-lamp"
              style={vars({ "--i": i })}
              cx={30 + i * 60}
              cy="12"
              r="4"
            />
          ))}
          <TeamScreen team="wolves" round={round} x={36} />
          <TeamScreen team="ravens" round={round} x={586} />
          <rect
            className="es-screen-glow"
            x="150"
            y="28"
            width="420"
            height="220"
            rx="12"
          />
          <rect
            className="es-screen"
            x="154"
            y="32"
            width="412"
            height="212"
            rx="9"
            fill={`url(#${id}s)`}
          />
          <Minimap key={index} round={round} phase={phase} />
          <path className="es-stage" d="M90 250H630L700 330H20Z" />
          <path className="es-stage-edge" d="M20 330H700" />
          <Desk team="wolves" x={150} />
          <Desk team="ravens" x={436} />
          <g clipPath={`url(#${id}l)`}>
            <rect className="es-led" x="120" y="318" width="480" height="20" />
            <text className="es-led-text" y="333">
              {"ESPORTS  ●  OUTCOMIA  ●  ".repeat(8)}
            </text>
          </g>
          {done && <Pyro key={`p${index}`} team={round.winner} />}
          <Crowd />
        </svg>

        <div className="es-board">
          <Emblem team="wolves" />
          <span className="es-tag">{DEMO_TEAMS.wolves.tag}</span>
          <strong className="es-score">
            <span key={`w${score[0]}`}>{score[0]}</span>
            <i>:</i>
            <span key={`r${score[1]}`}>{score[1]}</span>
          </strong>
          <span className="es-tag">{DEMO_TEAMS.ravens.tag}</span>
          <Emblem team="ravens" />
          <span className="es-board-sub">
            <em className="es-board-meta">
              {t("Map {value0} · Round {value1}", {
                value0: 2,
                value1: round.round,
              })}
            </em>
            <span className="es-phase">{phaseLabel}</span>
          </span>
          <span className="es-timer" key={`${index}${phase}`} />
        </div>

        <ol className="es-feed" key={`f${index}`}>
          {(phase === "fight" || done) &&
            round.kills.map((kill, k) => (
              <li key={k} style={vars({ "--k": k })}>
                <b className={`es-${kill.by}`}>
                  {PLAYERS[kill.by][kill.killer]}
                </b>
                <svg viewBox="0 0 20 10">
                  <path d="M1 5h12l-3-3M13 5l-3 3M15 2v6" />
                </svg>
                <span className={`es-${other(kill.by)}`}>
                  {PLAYERS[other(kill.by)][kill.victim]}
                </span>
              </li>
            ))}
        </ol>

        <span className="es-demo">{t("Demo")}</span>
        {done && (
          <div className={`es-banner es-${round.winner}`} key={`b${index}`}>
            <Emblem team={round.winner} />
            <b>
              {t("{value0} win round {value1}", {
                value0: DEMO_TEAMS[round.winner].name,
                value1: round.round,
              })}
            </b>
          </div>
        )}
      </div>

      <div className="es-pops" aria-hidden="true">
        <div
          key={`q${index}`}
          className="es-pop"
          data-state={
            phase === "buy" ? "open" : phase === "win" ? "settled" : "locked"
          }
        >
          <small>
            {phase === "buy"
              ? t("New question")
              : phase === "win"
                ? t("Settled")
                : t("Locked")}
          </small>
          <strong>{t(q.text, { value0: round.round })}</strong>
          <span className="es-pop-chips">
            {chips.map((c) => (
              <span
                key={c}
                className={`es-chip es-${c}`}
                data-won={done && c === q.answer ? "true" : undefined}
              >
                {c === "yes"
                  ? t("YES")
                  : c === "no"
                    ? t("NO")
                    : DEMO_TEAMS[c].tag}
              </span>
            ))}
          </span>
          <span className="es-pop-time" />
          <svg className="es-pop-lock" viewBox="0 0 24 24">
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path className="es-shackle" d="M8 11V8a4 4 0 0 1 8 0v3" />
          </svg>
        </div>
      </div>
    </div>
  );
}
