"use client";
/** A looping demo match between two invented clubs: the open questions lock,
 * a shot goes in, the score changes and new questions pop up. Decorative; it
 * pauses off screen, and with reduced motion it shows one still moment. */
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../preferences-provider";
import {
  DEMO_CLUBS,
  DEMO_PHASES,
  DEMO_SCENES,
  nextDemoStep,
  scoreBefore,
  type DemoPhase,
  type DemoQuestion,
  type Side,
} from "../../lib/gameday";

const vars = (values: Record<string, string | number>) =>
  values as CSSProperties;

function Crest({ side }: { side: Side }) {
  return (
    <svg className={`gd-crest gd-${side}`} viewBox="0 0 32 36">
      <path d="M16 2l13 4v11c0 9-6 14-13 17C9 31 3 26 3 17V6z" />
      {side === "home" ? (
        <path
          className="gd-crest-ink"
          d="M16 9l2.2 5 5.4.5-4.1 3.6 1.2 5.3-4.7-2.8-4.7 2.8 1.2-5.3-4.1-3.6 5.4-.5z"
        />
      ) : (
        <path className="gd-crest-ink" d="M8 10l8 14 8-14h-4.6L16 17l-3.4-7z" />
      )}
    </svg>
  );
}

function Floodlight({
  x,
  flip = false,
  beam,
}: {
  x: number;
  flip?: boolean;
  beam: string;
}) {
  return (
    <g transform={`translate(${x} 0)${flip ? " scale(-1 1)" : ""}`}>
      <path
        className="gd-beam"
        fill={`url(#${beam})`}
        d="M0 44 L330 470 L90 470 Z"
      />
      <path className="gd-pole" d="M0 60V196" />
      <rect
        className="gd-lamp-box"
        x="-24"
        y="30"
        width="48"
        height="30"
        rx="5"
      />
      {[-14, 0, 14].map((dx, i) => (
        <circle
          key={dx}
          className="gd-lamp"
          style={vars({ "--i": i })}
          cx={dx}
          cy="45"
          r="5"
        />
      ))}
    </g>
  );
}

function Crowd() {
  return (
    <g>
      {[0, 1, 2, 3].flatMap((row) =>
        Array.from({ length: 34 }, (_, i) => (
          <circle
            key={`${row}-${i}`}
            className={`gd-fan gd-fan-${(i * 7 + row * 3) % 5}`}
            style={vars({ "--i": i + row * 2 })}
            cx={42 + i * 19 + (row % 2) * 9}
            cy={128 + row * 13}
            r={3.6}
          />
        )),
      )}
      {[96, 214, 318, 455, 560, 640].map((x, i) => (
        <circle
          key={x}
          className="gd-flash"
          style={vars({ "--i": i })}
          cx={x}
          cy={132 + (i % 3) * 14}
          r="6"
        />
      ))}
    </g>
  );
}

function Scene({ scene, phase }: { scene: number; phase: DemoPhase }) {
  const { scorer, target } = DEMO_SCENES[scene];
  const [tx, ty] = target;
  const right = tx > 360;
  const start = right ? [150, 418] : [468, 418];
  const path = `M${start[0]} ${start[1]}C${right ? 230 : 440} 260 ${right ? 320 : 390} ${ty - 36} ${tx} ${ty}`;
  const keeper: Side = scorer === "home" ? "away" : "home";
  return (
    <g className="gd-play" data-phase={phase}>
      {/* The keeper dives the wrong way. */}
      <g
        className={`gd-keeper gd-kit-${keeper}`}
        style={vars({ "--dive": right ? -1 : 1 })}
      >
        <circle cx="360" cy="166" r="8" />
        <rect x="350" y="175" width="20" height="24" rx="8" />
        <path d="M352 180l-14-9M368 180l14-9M355 198v13M365 198v13" />
      </g>
      <path className="gd-trail" pathLength={1} d={path} />
      <ellipse
        className="gd-shadow"
        style={vars({
          offsetPath: `path("M${start[0]} 434Q${right ? 290 : 430} 330 ${tx} 226")`,
        })}
        rx="15"
        ry="5"
      />
      <g
        className={`gd-striker gd-kit-${scorer}`}
        style={vars({ "--from": right ? -1 : 1 })}
      >
        <g
          transform={`translate(${start[0] + (right ? -44 : 44)} 0)${right ? "" : " scale(-1 1)"}`}
        >
          <circle cy="330" r="13" />
          <rect x="-15" y="345" width="30" height="40" rx="11" />
          <path
            className="gd-limb"
            d="M-13 352l-15 18M13 352l17 13M-7 384l-5 34"
          />
          <path className="gd-limb gd-leg" d="M7 384l7 34" />
        </g>
      </g>
      <g className="gd-ball" style={vars({ offsetPath: `path("${path}")` })}>
        <circle r="15" />
        <path d="M0-7l6.6 4.8-2.5 7.8h-8.2l-2.5-7.8zM0-7v-8M6.6-2.2l7.6-2.5M4.1 5.6l4.7 6.4M-4.1 5.6l-4.7 6.4M-6.6-2.2l-7.6-2.5" />
      </g>
      <circle className="gd-ring" cx={tx} cy={ty} r="12" />
      <circle className="gd-ring gd-ring-2" cx={tx} cy={ty} r="12" />
      {Array.from({ length: 12 }, (_, i) => (
        <path
          key={i}
          className="gd-spark"
          d="M0-16V-32"
          transform={`translate(${tx} ${ty}) rotate(${i * 30})`}
        />
      ))}
    </g>
  );
}

function Confetti({ scorer }: { scorer: Side }) {
  return (
    <div className={`gd-confetti gd-${scorer}`}>
      {Array.from({ length: 44 }, (_, i) => (
        <i
          key={i}
          style={vars({
            left: `${(i * 37) % 100}%`,
            "--drift": `${((i * 53) % 90) - 45}px`,
            "--turn": `${((i * 97) % 720) - 360}deg`,
            animationDelay: `${(i * 41) % 500}ms`,
          })}
        />
      ))}
    </div>
  );
}

export function QuestionChips({ kind }: { kind: DemoQuestion["kind"] }) {
  const { t } = useI18n();
  return (
    <span className="gd-chips">
      {kind === "binary" ? (
        <>
          <b className="yes">{t("YES")}</b>
          <b className="no">{t("NO")}</b>
        </>
      ) : (
        <>
          <b className="home">{DEMO_CLUBS.home.short}</b>
          <b className="none">{t("No goal")}</b>
          <b className="away">{DEMO_CLUBS.away.short}</b>
        </>
      )}
    </span>
  );
}

const PATH_PADLOCK = (
  <svg viewBox="0 0 64 72">
    <path className="gd-shackle" d="M18 34V22a14 14 0 0 1 28 0v12" />
    <rect x="10" y="32" width="44" height="34" rx="9" />
    <path className="gd-keyhole" d="M32 44v10" />
  </svg>
);

export function StadiumArt() {
  const { t } = useI18n();
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const root = useRef<HTMLDivElement>(null);
  const [{ scene, phase }, setStep] = useState<{
    scene: number;
    phase: DemoPhase;
  }>({
    scene: 0,
    phase: "lock",
  });
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStep({ scene: 0, phase: "ask" });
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
    const ms = DEMO_PHASES.find(([name]) => name === phase)![1];
    const timer = setTimeout(
      () => setStep((s) => nextDemoStep(s.scene, s.phase)),
      ms,
    );
    return () => clearTimeout(timer);
  }, [running, scene, phase]);

  const current = DEMO_SCENES[scene];
  const scored = phase === "goal" || phase === "ask";
  const score = scored ? current.score : scoreBefore(scene);
  // While the next shot is prepared, the previous scene's questions lock.
  const asked =
    phase === "ask" ? scene : phase === "lock" && scene > 0 ? scene - 1 : null;
  const questions = asked === null ? [] : DEMO_SCENES[asked].questions;
  const minute =
    phase === "ask" || phase === "goal"
      ? current.minute
      : Math.max(1, current.minute - 1);

  return (
    <div
      ref={root}
      className="gd-stadium"
      data-phase={phase}
      data-paused={running ? undefined : "true"}
      role="img"
      aria-label={t(
        "Illustration: a demo match between two invented clubs. Questions lock, a goal is scored and new questions open.",
      )}
    >
      <div className="gd-view" aria-hidden="true">
        <svg viewBox="0 0 720 460">
          <defs>
            <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--gd-light)" stopOpacity="0.42" />
              <stop offset="1" stopColor="var(--gd-light)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${id}g`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--gd-grass-far)" />
              <stop offset="1" stopColor="var(--gd-grass-near)" />
            </linearGradient>
            <clipPath id={`${id}p`}>
              <path d="M120 210H600L760 470H-40Z" />
            </clipPath>
            <clipPath id={`${id}l`}>
              <rect x="0" y="182" width="720" height="24" />
            </clipPath>
          </defs>
          {Array.from({ length: 16 }, (_, i) => (
            <circle
              key={i}
              className="gd-star"
              style={vars({ "--i": i })}
              cx={20 + ((i * 89) % 690)}
              cy={10 + ((i * 47) % 62)}
              r={1 + (i % 3) * 0.5}
            />
          ))}
          <path className="gd-comet" d="M0 0l-54 18" />
          <path className="gd-stand" d="M0 118Q360 70 720 118V206H0Z" />
          <Crowd />
          {[
            [128, "home"],
            [592, "away"],
          ].map(([x, side]) => (
            <g
              key={side}
              className={`gd-flag gd-${side}`}
              transform={`translate(${x} 84)`}
            >
              <path className="gd-pole" d="M0 0V74" />
              <path
                className="gd-cloth"
                d="M2 2c14-7 24 7 40 0v24c-16 7-26-7-40 0z"
              />
            </g>
          ))}
          <g clipPath={`url(#${id}l)`}>
            <rect className="gd-led" x="0" y="184" width="720" height="22" />
            <text className="gd-led-text" y="200">
              {"GAMEDAY  ●  OUTCOMIA  ●  ".repeat(8)}
            </text>
          </g>
          <g clipPath={`url(#${id}p)`}>
            <rect
              x="-40"
              y="206"
              width="800"
              height="270"
              fill={`url(#${id}g)`}
            />
            {[0, 2, 4].map((i) => (
              <path
                key={i}
                className="gd-stripe"
                d={`M${120 + i * 80} 206H${200 + i * 80}L${93 + i * 133} 476H${-40 + i * 133}Z`}
              />
            ))}
            <g className="gd-lines">
              <path d="M120 214H600M188 214L118 320H602L532 214M268 214L246 254H474L452 214" />
              <path d="M280 320Q360 368 440 320" />
              <circle cx="360" cy="288" r="3" className="gd-spot" />
            </g>
          </g>
          <Floodlight x={70} beam={`${id}b`} />
          <Floodlight x={650} flip beam={`${id}b`} />
          <g className="gd-goal">
            <path
              className="gd-net"
              d="M270 214V126H450V214M270 150H450M270 172H450M270 194H450M300 126V214M330 126V214M360 126V214M390 126V214M420 126V214"
            />
            <path className="gd-post" d="M266 216V122H454V216" />
          </g>
          <Scene key={scene} scene={scene} phase={phase} />
        </svg>
        <div className="gd-board">
          <Crest side="home" />
          <span className="gd-club">{DEMO_CLUBS.home.name}</span>
          <strong className="gd-score">
            <span key={`h${score[0]}`}>{score[0]}</span>
            <i>–</i>
            <span key={`a${score[1]}`}>{score[1]}</span>
          </strong>
          <span className="gd-club">{DEMO_CLUBS.away.name}</span>
          <Crest side="away" />
          <em>{minute}′</em>
        </div>
        <span className="gd-demo">{t("Demo")}</span>
        {phase === "goal" && (
          <>
            <div className={`gd-goal-banner gd-${current.scorer}`}>
              <Crest side={current.scorer} />
              <b>{t("GOAL!")}</b>
            </div>
            <Confetti scorer={current.scorer} />
          </>
        )}
        <div className="gd-lock">{PATH_PADLOCK}</div>
      </div>
      <div className="gd-pops" aria-hidden="true">
        {questions.map((q, i) => (
          <div
            key={`${asked}-${i}`}
            className="gd-pop"
            data-locked={phase === "lock" || undefined}
            style={vars({ "--i": i })}
          >
            <small>{phase === "lock" ? t("Locked") : t("New question")}</small>
            <strong>
              {/* Word joiners keep a score such as 2–0 on one line. */}
              {t(q.text, {
                value0: q.club ? DEMO_CLUBS[q.club].name : "",
              }).replace("–", "\u2060–\u2060")}
            </strong>
            <QuestionChips kind={q.kind} />
            <span className="gd-pop-time" />
            <span className="gd-pop-lock">{PATH_PADLOCK}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
