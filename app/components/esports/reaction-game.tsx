"use client";
/** Five rounds of reaction time: wait for green, then click or tap. Clicking
 * early is a false start and the round restarts. Just for fun: nothing is
 * saved. */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../preferences-provider";
import {
  REACTION_ROUNDS,
  reactionDelay,
  reactionRating,
} from "../../lib/esports";

type Phase = "idle" | "wait" | "go" | "early" | "result" | "over";
const RATINGS = {
  elite: "Pro reflexes",
  fast: "Fast",
  good: "Good",
  slow: "Keep practising",
} as const;

export function ReactionGame() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>("idle");
  const [times, setTimes] = useState<number[]>([]);
  const [best, setBest] = useState<number | null>(null);
  const greenAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function arm() {
    setPhase("wait");
    timer.current = setTimeout(() => {
      greenAt.current = performance.now();
      setPhase("go");
    }, reactionDelay());
  }
  function press() {
    if (phase === "idle" || phase === "over") {
      setTimes([]);
      arm();
    } else if (phase === "wait") {
      if (timer.current) clearTimeout(timer.current);
      setPhase("early");
    } else if (phase === "go") {
      const ms = Math.round(performance.now() - greenAt.current);
      const next = [...times, ms];
      setTimes(next);
      if (next.length >= REACTION_ROUNDS) {
        const avg = Math.round(next.reduce((a, b) => a + b, 0) / next.length);
        setBest((b) => (b === null ? avg : Math.min(b, avg)));
        setPhase("over");
      } else setPhase("result");
    } else arm();
  }

  const last = times.at(-1);
  const average = times.length
    ? Math.round(times.reduce((a, b) => a + b, 0) / times.length)
    : null;
  const message =
    phase === "idle"
      ? t("Click or tap to start")
      : phase === "wait"
        ? t("Wait for green…")
        : phase === "go"
          ? t("Click!")
          : phase === "early"
            ? t("Too soon! Click to try that round again.")
            : phase === "result"
              ? t("{value0} ms. Click for the next round.", {
                  value0: last ?? 0,
                })
              : t("Average {value0} ms. {value1}", {
                  value0: average ?? 0,
                  value1: t(RATINGS[reactionRating(average ?? 999)]),
                });
  return (
    <div className="es-aim es-react">
      <button
        type="button"
        className="es-react-pad"
        data-phase={phase}
        onPointerDown={(e) => {
          e.preventDefault();
          press();
        }}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            press();
          }
        }}
      >
        <span className="es-react-message" role="status">
          {message}
        </span>
        <span className="es-react-rounds" aria-hidden="true">
          {Array.from({ length: REACTION_ROUNDS }, (_, i) => (
            <span key={i} data-done={i < times.length || undefined}>
              {times[i] ? `${times[i]}` : ""}
            </span>
          ))}
        </span>
      </button>
      <div className="es-aim-side">
        <h2 className="ui-h2">{t("Reaction: wait for green")}</h2>
        <p className="ui-lead">
          {t(
            "Five rounds. When the pad turns green, click or tap as fast as you can. Clicking early is a false start.",
          )}
        </p>
        <p className="gd-note">
          {t("Just for fun. No wallet, no money, nothing is saved.")}
        </p>
        <p className="es-aim-best" role="status">
          {t("Best this visit: {value0}", {
            value0: best === null ? "—" : `${best} ms`,
          })}
        </p>
      </div>
    </div>
  );
}
