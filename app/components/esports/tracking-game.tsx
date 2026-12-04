"use client";
/** A 15-second tracking drill: keep the crosshair on a target that drifts
 * and speeds up. The score is the share of time on target. Mouse, pen or a
 * finger dragged across the screen. Just for fun: nothing is saved. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../preferences-provider";
import {
  TRACK_RADIUS,
  TRACK_ROUND_MS,
  onTrack,
  trackPoint,
} from "../../lib/esports";

type Phase = "idle" | "playing" | "over";

export function TrackingGame() {
  const { t } = useI18n();
  const screen = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [onMs, setOnMs] = useState(0);
  const [locked, setLocked] = useState(false);
  const [best, setBest] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [size, setSize] = useState(48);
  // The target's diameter follows the screen's shorter side.
  useEffect(() => {
    const el = screen.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize(Math.round(TRACK_RADIUS * 2 * Math.min(width, height)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (phase !== "playing") return;
    let frame = 0;
    const start = performance.now();
    let last = start;
    let on = 0;
    let run = 0;
    let longest = 0;
    const step = (now: number) => {
      const ms = now - start;
      const dt = now - last;
      last = now;
      const box = screen.current?.getBoundingClientRect();
      const target = trackPoint(ms);
      const hit =
        !!box &&
        !!pointer.current &&
        onTrack(
          pointer.current.x,
          pointer.current.y,
          target,
          box.width,
          box.height,
        );
      if (hit) {
        on += dt;
        run += dt;
        longest = Math.max(longest, run);
      } else run = 0;
      setElapsed(Math.min(ms, TRACK_ROUND_MS));
      setOnMs(on);
      setLocked(hit);
      setStreak(run);
      setBestStreak(longest);
      if (ms >= TRACK_ROUND_MS) {
        setPhase("over");
        setBest((b) => Math.max(b, Math.round((on / TRACK_ROUND_MS) * 100)));
        return;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  function move(event: React.PointerEvent) {
    const box = screen.current?.getBoundingClientRect();
    if (!box) return;
    pointer.current = {
      x: ((event.clientX - box.left) / box.width) * 100,
      y: ((event.clientY - box.top) / box.height) * 100,
    };
  }

  const target = trackPoint(phase === "playing" ? elapsed : 0);
  const score = Math.round((onMs / TRACK_ROUND_MS) * 100);
  const left = TRACK_ROUND_MS - elapsed;
  return (
    <div className="es-aim es-tracking">
      <div
        ref={screen}
        className="es-aim-screen"
        data-phase={phase}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => (pointer.current = null)}
        role="group"
        aria-label={t("Tracking drill")}
      >
        <div className="es-aim-hud" aria-hidden={phase !== "playing"}>
          <span>
            {t("On target")} <b>{score}%</b>
          </span>
          <span className="es-aim-combo" data-hot={streak > 1500 || undefined}>
            {t("Lock")} <b>{(streak / 1000).toFixed(1)}s</b>
          </span>
          <span>
            {t("Time")} <b>{(left / 1000).toFixed(1)}s</b>
          </span>
        </div>
        <span
          className="es-aim-clock"
          style={{ "--left": left / TRACK_ROUND_MS } as CSSProperties}
        />
        {phase === "playing" && (
          <span
            className="es-tracking-target"
            data-locked={locked || undefined}
            style={
              {
                left: `${target.x}%`,
                top: `${target.y}%`,
                "--size": `${size}px`,
              } as CSSProperties
            }
            aria-hidden="true"
          />
        )}
        {phase !== "playing" && (
          <div className="es-aim-overlay">
            {phase === "over" ? (
              <>
                <p className="es-aim-title">
                  {score >= best && score > 0
                    ? t("New best!")
                    : t("Time's up!")}
                </p>
                <dl className="es-aim-stats">
                  <div>
                    <dt>{t("On target")}</dt>
                    <dd>{score}%</dd>
                  </div>
                  <div>
                    <dt>{t("Longest lock")}</dt>
                    <dd>{(bestStreak / 1000).toFixed(1)}s</dd>
                  </div>
                </dl>
              </>
            ) : (
              <p className="es-aim-title">{t("Ready?")}</p>
            )}
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={() => {
                setElapsed(0);
                setOnMs(0);
                setStreak(0);
                setBestStreak(0);
                setPhase("playing");
              }}
            >
              {phase === "over" ? t("Play again") : t("Start")}
            </button>
          </div>
        )}
      </div>
      <div className="es-aim-side">
        <h2 className="ui-h2">{t("Tracking: stay on target")}</h2>
        <p className="ui-lead">
          {t(
            "Keep your crosshair on the moving target for 15 seconds. It drifts faster as the clock runs down. On a phone, drag your finger.",
          )}
        </p>
        <p className="gd-note">
          {t("Just for fun. No wallet, no money, nothing is saved.")}
        </p>
        <p className="es-aim-best" role="status">
          {t("Best this visit: {value0}", { value0: `${best}%` })}
        </p>
      </div>
    </div>
  );
}
