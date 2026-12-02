"use client";
/** An example match clock: drag it, or let it run, to see each market lock
 * before the part of the match it predicts. Not a live match. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../preferences-provider";
import {
  CLOCK_END,
  CLOCK_START,
  MATCH_WINDOWS,
  clockPercent,
  windowState,
} from "../../lib/gameday";

/** Match minutes shown per real second. */
const SPEED = 6;
const STATE_LABELS = {
  open: "Open to trade",
  locked: "Locked",
  ended: "Waiting for the result",
} as const;

export function MatchClock() {
  const { t } = useI18n();
  const [minute, setMinute] = useState(CLOCK_START);
  const [playing, setPlaying] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const touched = useRef(false);

  // Runs by itself once visible, unless the visitor took over or prefers less motion.
  useEffect(() => {
    const node = root.current;
    if (
      !node ||
      typeof IntersectionObserver === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => !touched.current && setPlaying(entry.isIntersecting),
      { threshold: 0.35 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let frame = 0,
      last = performance.now();
    const step = (now: number) => {
      // A background tab pauses frames; never jump by the time it was hidden.
      const seconds = Math.min(0.1, (now - last) / 1000);
      last = now;
      setMinute((m) => {
        const next = m + seconds * SPEED;
        return next >= CLOCK_END ? CLOCK_START : next;
      });
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const label =
    minute < 0
      ? t("Before kickoff")
      : minute >= 90
        ? t("Full time")
        : `${Math.floor(minute)}′`;
  // The ball wanders over the mini pitch; purely decorative.
  const ball = {
    "--x": `${50 + (minute > 0 ? 36 * Math.sin(minute / 5) : 0)}%`,
    "--y": `${50 + (minute > 0 ? 30 * Math.sin(minute / 3.1) : 0)}%`,
  } as CSSProperties;

  return (
    <div className="gd-clock" ref={root}>
      <div className="gd-clock-head">
        <div className="gd-mini" style={ball} aria-hidden="true">
          <i />
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <s key={i} style={{ "--i": i } as CSSProperties} />
          ))}
          <b />
        </div>
        <strong className="gd-minute ui-num">{label}</strong>
        <button
          type="button"
          className="ui-btn"
          onClick={() => {
            touched.current = true;
            setPlaying((p) => !p);
          }}
        >
          {playing ? t("Pause") : t("Play")}
        </button>
      </div>
      <div
        className="gd-track"
        style={{ "--at": `${clockPercent(minute)}%` } as CSSProperties}
      >
        <span className="gd-track-fill" aria-hidden="true" />
        {MATCH_WINDOWS.map((w) => (
          <span
            key={w.key}
            className={`gd-mark${minute >= w.lock ? " is-locked" : ""}`}
            style={{ left: `${clockPercent(w.lock)}%` }}
            aria-hidden="true"
          />
        ))}
        <input
          type="range"
          min={CLOCK_START}
          max={CLOCK_END}
          step={1}
          value={Math.round(minute)}
          aria-label={t("Match minute")}
          aria-valuetext={label}
          onChange={(e) => {
            touched.current = true;
            setPlaying(false);
            setMinute(Number(e.target.value));
          }}
        />
      </div>
      <ul className="gd-windows">
        {MATCH_WINDOWS.map((w) => {
          const state = windowState(w, minute);
          return (
            <li
              key={`${w.key}-${state}`}
              className="gd-window"
              data-state={state}
            >
              <span className="gd-window-lock" aria-hidden="true">
                <svg viewBox="0 0 64 72">
                  <path
                    className="gd-shackle"
                    d="M18 34V22a14 14 0 0 1 28 0v12"
                  />
                  <rect x="10" y="32" width="44" height="34" rx="9" />
                </svg>
              </span>
              <span className="gd-window-text">
                <strong>{t(w.title)}</strong>
                <small>{t(w.rule)}</small>
              </span>
              <span className="gd-window-state">{t(STATE_LABELS[state])}</span>
              <span className="gd-window-bar" aria-hidden="true">
                <i
                  style={{
                    left: `${clockPercent(w.lock)}%`,
                    width: `${clockPercent(w.end) - clockPercent(w.lock)}%`,
                  }}
                />
                <b style={{ left: `${clockPercent(minute)}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
      <p className="gd-note">{t("Example, not a live match.")}</p>
    </div>
  );
}
