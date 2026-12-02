"use client";
/** A 20-second aim trainer: targets appear on the arena screen and shrink
 * away; hit them before they vanish. Streaks score more, a miss resets the
 * streak. Just for fun: no wallet, nothing is saved. */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { useI18n } from "../preferences-provider";
import {
  AIM_MAX_TARGETS as MAX_TARGETS,
  AIM_ROUND_MS as ROUND_MS,
  hitPoints,
  spawnGap,
  targetLife,
} from "../../lib/esports";

interface Target {
  id: number;
  x: number;
  y: number;
  born: number;
  life: number;
  team: "wolves" | "ravens";
}
interface Burst {
  id: number;
  x: number;
  y: number;
  points: number;
}
type Phase = "idle" | "playing" | "over";

export function AimGame() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>("idle");
  const [now, setNow] = useState(0);
  const [targets, setTargets] = useState<Target[]>([]);
  const [bursts, setBursts] = useState<Burst[]>([]);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [bestCombo, setBestCombo] = useState(0);
  const [hits, setHits] = useState(0);
  const [shots, setShots] = useState(0);
  const [best, setBest] = useState(0);
  const start = useRef(0);
  const lastSpawn = useRef(0);
  const nextId = useRef(1);
  const live = useRef<Target[]>([]);
  const show = (list: Target[]) => {
    live.current = list;
    setTargets(list);
  };

  // One clock drives spawning, expiry and the end of the round.
  useEffect(() => {
    if (phase !== "playing") return;
    const tick = setInterval(() => {
      const at = performance.now();
      const elapsed = at - start.current;
      setNow(at);
      if (elapsed >= ROUND_MS) {
        setPhase("over");
        show([]);
        return;
      }
      // A target that fades unhit breaks the streak.
      const alive = live.current.filter((tg) => at - tg.born < tg.life);
      if (alive.length < live.current.length) setCombo(0);
      if (
        at - lastSpawn.current >= spawnGap(elapsed) &&
        alive.length < MAX_TARGETS
      ) {
        lastSpawn.current = at;
        alive.push({
          id: nextId.current++,
          x: 8 + Math.random() * 84,
          y: 14 + Math.random() * 74,
          born: at,
          life: targetLife(elapsed),
          team: Math.random() < 0.5 ? "wolves" : "ravens",
        });
      }
      show(alive);
    }, 50);
    return () => clearInterval(tick);
  }, [phase]);

  useEffect(() => {
    if (phase === "over") setBest((b) => Math.max(b, score));
  }, [phase, score]);

  function begin() {
    start.current = performance.now();
    lastSpawn.current = 0;
    setNow(start.current);
    show([]);
    setBursts([]);
    setScore(0);
    setCombo(0);
    setBestCombo(0);
    setHits(0);
    setShots(0);
    setPhase("playing");
  }

  function hit(target: Target, event: MouseEvent) {
    event.stopPropagation();
    if (phase !== "playing") return;
    const points = hitPoints(combo);
    show(live.current.filter((tg) => tg.id !== target.id));
    const streak = combo + 1;
    setScore((s) => s + points);
    setCombo(streak);
    setBestCombo((b) => Math.max(b, streak));
    setHits((h) => h + 1);
    setShots((s) => s + 1);
    const burst = { id: target.id, x: target.x, y: target.y, points };
    setBursts((list) => [...list.slice(-5), burst]);
    setTimeout(
      () => setBursts((list) => list.filter((b) => b.id !== burst.id)),
      600,
    );
  }

  function miss() {
    if (phase !== "playing") return;
    setCombo(0);
    setShots((s) => s + 1);
  }

  const left =
    phase === "playing"
      ? Math.max(0, ROUND_MS - (now - start.current))
      : ROUND_MS;
  const accuracy = shots ? Math.round((hits / shots) * 100) : 0;
  const newBest = phase === "over" && score > 0 && score >= best;

  return (
    <div className="es-aim">
      <div
        className="es-aim-screen"
        data-phase={phase}
        onClick={miss}
        role="group"
        aria-label={t("Aim trainer")}
      >
        <div className="es-aim-hud" aria-hidden={phase !== "playing"}>
          <span>
            {t("Score")} <b>{score}</b>
          </span>
          <span className="es-aim-combo" data-hot={combo >= 3 || undefined}>
            {t("Combo")} <b>×{combo}</b>
          </span>
          <span>
            {t("Time")} <b>{(left / 1000).toFixed(1)}s</b>
          </span>
        </div>
        <span
          className="es-aim-clock"
          style={{ "--left": left / ROUND_MS } as CSSProperties}
        />
        {targets.map((tg) => (
          <button
            key={tg.id}
            type="button"
            className={`es-aim-target es-${tg.team}`}
            style={
              {
                left: `${tg.x}%`,
                top: `${tg.y}%`,
                "--life": `${tg.life}ms`,
              } as CSSProperties
            }
            aria-label={t("Target")}
            onClick={(e) => hit(tg, e)}
          >
            <span />
          </button>
        ))}
        {bursts.map((b) => (
          <span
            key={b.id}
            className="es-aim-burst"
            style={{ left: `${b.x}%`, top: `${b.y}%` } as CSSProperties}
            aria-hidden="true"
          >
            +{b.points}
          </span>
        ))}
        {phase !== "playing" && (
          <div className="es-aim-overlay">
            {phase === "over" ? (
              <>
                <p className="es-aim-title">
                  {newBest ? t("New best!") : t("Time's up!")}
                </p>
                <dl className="es-aim-stats">
                  <div>
                    <dt>{t("Score")}</dt>
                    <dd>{score}</dd>
                  </div>
                  <div>
                    <dt>{t("Hits")}</dt>
                    <dd>{hits}</dd>
                  </div>
                  <div>
                    <dt>{t("Accuracy")}</dt>
                    <dd>{accuracy}%</dd>
                  </div>
                  <div>
                    <dt>{t("Best combo")}</dt>
                    <dd>×{bestCombo}</dd>
                  </div>
                </dl>
              </>
            ) : (
              <p className="es-aim-title">{t("Ready?")}</p>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={(e) => {
                e.stopPropagation();
                begin();
              }}
            >
              {phase === "over" ? t("Play again") : t("Start")}
            </button>
          </div>
        )}
      </div>
      <div className="es-aim-side">
        <h2 className="ui-h2">{t("While you wait: test your aim")}</h2>
        <p className="ui-lead">
          {t(
            "Hit the targets before they fade. Hits in a row build a combo worth more points; a miss resets it. You have 20 seconds.",
          )}
        </p>
        <p className="gd-note">
          {t("Just for fun. No wallet, no money, nothing is saved.")}
        </p>
        <p className="es-aim-best" role="status">
          {t("Best this visit: {value0}", { value0: best })}
        </p>
      </div>
    </div>
  );
}
