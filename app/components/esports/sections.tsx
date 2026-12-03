"use client";
/** Esports preview sections: the game list, a best-of-three series whose
 * markets lock map by map, and a bracket. All demo data; nothing trades. */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { useI18n } from "../preferences-provider";
import {
  BRACKET_STEPS,
  BRACKET_TEAMS,
  BRACKET_WINNERS,
  DEMO_TEAMS,
  ESPORTS_GAMES,
  GENRE_LABELS,
  SERIES_MAPS,
  SERIES_MARKETS,
  SERIES_SCORE,
  SERIES_STAGES,
  seriesState,
  type Genre,
} from "../../lib/esports";
import { GameArt } from "./game-art";

const vars = (values: Record<string, string | number>) =>
  values as CSSProperties;
const ACCENTS = [
  "var(--warn)",
  "var(--no)",
  "rgb(var(--hue-5-rgb))",
  "rgb(var(--hue-2-rgb))",
  "var(--accent)",
  "rgb(var(--hue-6-rgb))",
  "rgb(var(--hue-3-rgb))",
  "var(--ink)",
];

/** Runs `tick` every `ms` while `node` is on screen and motion is allowed. */
function useTicker(
  node: React.RefObject<HTMLElement | null>,
  ms: number,
  tick: () => void,
  enabled = true,
) {
  const [visible, setVisible] = useState(false);
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    const el = node.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    if (typeof IntersectionObserver === "undefined") return setVisible(true);
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [node]);
  useEffect(() => {
    if (!visible || !enabled) return;
    const timer = setInterval(() => latest.current(), ms);
    return () => clearInterval(timer);
  }, [visible, enabled, ms]);
}

/** Tilts a card toward the pointer on devices that hover. */
function tilt(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const el = event.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty(
    "--rx",
    `${((event.clientY - r.top) / r.height - 0.5) * -8}deg`,
  );
  el.style.setProperty(
    "--ry",
    `${((event.clientX - r.left) / r.width - 0.5) * 10}deg`,
  );
  el.style.setProperty(
    "--mx",
    `${((event.clientX - r.left) / r.width) * 100}%`,
  );
  el.style.setProperty(
    "--my",
    `${((event.clientY - r.top) / r.height) * 100}%`,
  );
}
function untilt(event: PointerEvent<HTMLElement>) {
  for (const p of ["--rx", "--ry"]) event.currentTarget.style.removeProperty(p);
}

export function GamesGrid() {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Genre | "all">("all");
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: ESPORTS_GAMES.length };
    for (const g of ESPORTS_GAMES) c[g.genre] = (c[g.genre] ?? 0) + 1;
    return c;
  }, []);
  const shown = ESPORTS_GAMES.filter(
    (g) => filter === "all" || g.genre === filter,
  );
  return (
    <>
      <div className="es-filters" role="group" aria-label={t("Genre")}>
        {(["all", ...Object.keys(GENRE_LABELS)] as (Genre | "all")[]).map(
          (g) => (
            <button
              key={g}
              type="button"
              aria-pressed={filter === g}
              onClick={() => setFilter(g)}
            >
              {t(g === "all" ? "All" : GENRE_LABELS[g])}{" "}
              <small>{counts[g] ?? 0}</small>
            </button>
          ),
        )}
      </div>
      <ul className="es-games" key={filter}>
        {shown.map((game, i) => (
          <li
            key={game.key}
            className="es-game"
            style={vars({
              "--i": i,
              "--c": ACCENTS[ESPORTS_GAMES.indexOf(game) % ACCENTS.length],
            })}
            onPointerMove={tilt}
            onPointerLeave={untilt}
          >
            <div className="es-game-stage">
              <GameArt art={game.art} />
              <span className="ui-badge es-soon">{t("Soon")}</span>
            </div>
            <div className="es-game-body">
              <p className="es-genre">{t(GENRE_LABELS[game.genre])}</p>
              <h3>{game.title}</h3>
              <ul className="es-markets" aria-label={t("Planned markets")}>
                {game.markets.map((m) => (
                  <li key={m}>{t(m)}</li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
      <p className="gd-note">
        {t(
          "Game names belong to their owners. Outcomia is not affiliated with any publisher, and the illustrations are our own.",
        )}
      </p>
    </>
  );
}

function Padlock() {
  return (
    <svg className="es-padlock" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path className="es-shackle" d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

export function SeriesTimeline() {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(0);
  const [auto, setAuto] = useState(true);
  useTicker(
    root,
    2600,
    () => setStage((s) => (s + 1) % SERIES_STAGES.length),
    auto,
  );
  const [w, r] = SERIES_SCORE[stage];
  const labels = ["Start", ...SERIES_MAPS, "Result"];
  return (
    <div className="es-series" ref={root} data-stage={stage}>
      <div className="es-series-top">
        <div className="es-series-score" aria-live="polite">
          <span>{DEMO_TEAMS.wolves.tag}</span>
          <strong>
            <b key={`w${w}`}>{w}</b>:<b key={`r${r}`}>{r}</b>
          </strong>
          <span>{DEMO_TEAMS.ravens.tag}</span>
          <em>{t(SERIES_STAGES[stage])}</em>
        </div>
        <button
          type="button"
          className="ui-btn es-play"
          onClick={() => setAuto((a) => !a)}
          aria-pressed={auto}
        >
          {auto ? t("Pause") : t("Play")}
        </button>
      </div>
      <div
        className="es-track"
        style={vars({ "--p": stage / (SERIES_STAGES.length - 1) })}
      >
        <span className="es-track-fill" />
        {SERIES_STAGES.map((s, i) => (
          <button
            key={s}
            type="button"
            className="es-node"
            data-done={i <= stage || undefined}
            aria-pressed={i === stage}
            aria-label={t(s)}
            onClick={() => {
              setAuto(false);
              setStage(i);
            }}
          >
            <span className="es-node-dot" />
            <span className="es-node-label">
              {i === 0 || i === 4 ? t(labels[i]) : labels[i]}
            </span>
          </button>
        ))}
      </div>
      <ul className="es-series-markets">
        {SERIES_MARKETS.map((m, i) => {
          const state = seriesState(m, stage);
          return (
            <li key={m.title} data-state={state} style={vars({ "--i": i })}>
              <span className="es-series-title">{t(m.title)}</span>
              <span className="es-state">
                {state === "locked" && <Padlock />}
                {state === "settled" && (
                  <svg
                    className="es-check"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path pathLength={1} d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                )}
                {t(
                  state === "open"
                    ? "Open"
                    : state === "locked"
                      ? "Locked"
                      : "Settled",
                )}
              </span>
              <span className="es-result">
                {state === "settled"
                  ? m.result === "YES"
                    ? t("YES")
                    : m.result
                  : "—"}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Bracket geometry: rows of the quarterfinal slots, semifinal slots and the
 * two finalist rows, mirrored for the right half. */
const ROW = [20, 60, 150, 190];
const SF = [40, 170];
const FIN = [92, 132];
const W = 720;
const mirror = (x: number, w: number, right: boolean) =>
  right ? W - x - w : x;

export function Bracket() {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(BRACKET_STEPS - 1);
  const ticking = useRef(false);
  useTicker(root, 950, () => {
    ticking.current = true;
    setStep((s) => (s + 1) % BRACKET_STEPS);
  });
  // Before the first tick (and with reduced motion) show the finished bracket.
  const shown = ticking.current ? step : BRACKET_STEPS - 1;
  const [qf, sf, fin] = BRACKET_WINNERS;
  const qfDone = (m: number) => shown >= m + 1;
  const sfDone = (m: number) => shown >= 5 + m;
  const finalDone = shown >= 7;

  const slot = (
    key: string,
    x: number,
    y: number,
    w: number,
    name: string | null,
    state: "won" | "lost" | "idle",
  ) => (
    <g key={key} className="es-slot" data-state={state}>
      <rect x={x} y={y} width={w} height="30" rx="7" />
      <text x={x + 12} y={y + 20}>
        {name ?? "—"}
      </text>
    </g>
  );

  const parts: React.ReactNode[] = [];
  const links: React.ReactNode[] = [];
  for (const right of [false, true]) {
    const base = right ? 4 : 0;
    for (let i = 0; i < 4; i++) {
      const team = base + i;
      const m = Math.floor(team / 2);
      const decided = qfDone(m);
      const won = decided && qf[m] === team;
      const x = mirror(14, 140, right);
      parts.push(
        slot(
          `q${team}`,
          x,
          ROW[i],
          140,
          BRACKET_TEAMS[team],
          decided ? (won ? "won" : "lost") : "idle",
        ),
      );
      const y1 = ROW[i] + 15;
      const y2 = SF[Math.floor(i / 2)] + 15;
      const d = right
        ? `M${W - 154} ${y1}H${W - 164}V${y2}H${W - 174}`
        : `M154 ${y1}H164V${y2}H174`;
      links.push(
        <path
          key={`lq${team}`}
          className="es-link"
          data-lit={won || undefined}
          pathLength={1}
          d={d}
        />,
      );
    }
    for (let k = 0; k < 2; k++) {
      const m = (right ? 2 : 0) + k;
      const team = qfDone(m) ? qf[m] : null;
      const s = right ? 1 : 0;
      const decided = sfDone(s);
      const won = decided && team !== null && sf[s] === team;
      parts.push(
        slot(
          `s${m}`,
          mirror(174, 112, right),
          SF[k],
          112,
          team === null ? null : BRACKET_TEAMS[team],
          decided ? (won ? "won" : "lost") : "idle",
        ),
      );
      const y1 = SF[k] + 15;
      const y2 = FIN[s] + 15;
      const d = right
        ? `M${W - 286} ${y1}H${W - 296}V${y2}H${W - 306}`
        : `M286 ${y1}H296V${y2}H306`;
      links.push(
        <path
          key={`ls${m}`}
          className="es-link"
          data-lit={won || undefined}
          pathLength={1}
          d={d}
        />,
      );
    }
  }
  for (let s = 0; s < 2; s++) {
    const team = sfDone(s) ? sf[s] : null;
    parts.push(
      slot(
        `f${s}`,
        306,
        FIN[s],
        108,
        team === null ? null : BRACKET_TEAMS[team],
        finalDone ? (fin[0] === team ? "won" : "lost") : "idle",
      ),
    );
  }

  return (
    <div className="es-bracket" ref={root} data-final={finalDone || undefined}>
      <svg
        viewBox="0 0 720 230"
        role="img"
        aria-label={t(
          "Illustration: an eight-team bracket with invented teams, decided match by match.",
        )}
      >
        {links}
        {parts}
        <g className="es-trophy">
          <g className="es-rays">
            {Array.from({ length: 12 }, (_, i) => (
              <path
                key={i}
                d="M360 40V6"
                transform={`rotate(${i * 30} 360 46)`}
              />
            ))}
          </g>
          <path
            className="es-cup"
            d="M346 26h28v10a14 14 0 0 1-28 0zM346 30h-7a7 7 0 0 0 9 9M374 30h7a7 7 0 0 1-9 9M356 50h8v8h-8zM350 60h20v5h-20z"
          />
        </g>
        <text className="es-champion" x="360" y="86">
          {finalDone
            ? t("{value0} are champions", { value0: BRACKET_TEAMS[fin[0]] })
            : t("Grand final")}
        </text>
        {finalDone &&
          Array.from({ length: 18 }, (_, i) => (
            <circle
              key={`c${step}${i}`}
              className="es-confetto"
              style={vars({
                "--i": i,
                "--x": `${Math.round(Math.cos((i / 18) * 2 * Math.PI) * 80)}px`,
                "--y": `${Math.round(Math.sin((i / 18) * 2 * Math.PI) * 40 - 20)}px`,
              })}
              cx="360"
              cy="46"
              r="3"
            />
          ))}
      </svg>
    </div>
  );
}
