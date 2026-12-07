"use client";
/** Moving example questions and a penalty game to play while you wait. */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../preferences-provider";
import { DEMO_CLUBS, DEMO_SCENES } from "../../lib/gameday";
import { QuestionChips } from "./stadium";

/** Example questions sliding past in two directions. */
export function QuestionStrip() {
  const { t } = useI18n();
  const questions = DEMO_SCENES.flatMap((s) => s.questions);
  return (
    <div className="gd-strip" aria-hidden="true">
      {[0, 1].map((row) => (
        <div key={row} className="gd-strip-row">
          {[0, 1].map((copy) => (
            <div key={copy}>
              {questions.map((q, i) => (
                <span key={i} className="gd-strip-card">
                  <strong>
                    {t(q.text, { value0: q.club ? DEMO_CLUBS[q.club].name : "" })}
                  </strong>
                  <QuestionChips kind={q.kind} />
                </span>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const AIMS = ["left", "centre", "right"] as const;
type Aim = (typeof AIMS)[number];
const AIM_LABELS: Record<Aim, string> = {
  left: "Shoot left",
  centre: "Shoot centre",
  right: "Shoot right",
};
const DIVE_LABELS: Record<Aim, string> = {
  left: "Dive left",
  centre: "Stay centre",
  right: "Dive right",
};
type Role = "shooter" | "keeper";

/** Take a penalty, or stand in goal and save one. Just for fun: no wallet,
 * no money, nothing is stored. */
export function PenaltyGame() {
  const { t } = useI18n();
  const [role, setRole] = useState<Role>("shooter");
  const [shot, setShot] = useState<{ aim: Aim; dive: Aim; goal: boolean; n: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [wins, setWins] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  function switchRole(next: Role) {
    if (busy || next === role) return;
    setRole(next);
    setShot(null);
    setWins(0);
  }
  /** As the shooter you pick the aim; as the keeper you pick the dive. */
  function play(choice: Aim) {
    if (busy) return;
    const other = AIMS[Math.floor(Math.random() * AIMS.length)];
    const aim = role === "shooter" ? choice : other;
    const dive = role === "shooter" ? other : choice;
    const goal = dive !== aim;
    const won = role === "shooter" ? goal : !goal;
    setBusy(true);
    setShot((s) => ({ aim, dive, goal, n: (s?.n ?? 0) + 1 }));
    timer.current = setTimeout(() => {
      if (won) setWins((w) => w + 1);
      setBusy(false);
    }, 1100);
  }
  const x = (a: Aim | undefined) => (a === "left" ? -1 : a === "right" ? 1 : 0);
  const taken = (shot?.n ?? 0) - (busy ? 1 : 0);
  return (
    <div className="gd-penalty" data-role={role}>
      <svg
        key={shot?.n ?? 0}
        className={shot ? (shot.goal ? "is-goal" : "is-saved") : undefined}
        viewBox="0 0 420 250"
        aria-hidden="true"
        style={{ "--aim": x(shot?.aim), "--dive": x(shot?.dive) } as React.CSSProperties}
      >
        <rect className="gd-p-grass" x="0" y="168" width="420" height="82" />
        <path className="gd-net" d="M70 168V34H350V168M70 67H350M70 100H350M70 134H350M117 34V168M163 34V168M210 34V168M257 34V168M303 34V168" />
        <path className="gd-post" d="M66 170V30H354V170" />
        <g className={`gd-p-keeper ${role === "keeper" ? "gd-kit-home" : "gd-kit-away"}${shot ? " is-diving" : ""}`}>
          <circle cx="210" cy="92" r="13" />
          <rect x="192" y="106" width="36" height="40" rx="13" />
          <path d="M195 114l-24-16M225 114l24-16M201 146v22M219 146v22" />
        </g>
        {role === "keeper" && !busy && (
          <g className="gd-p-zones">
            {AIMS.map((a) => (
              <rect key={a} x={70 + AIMS.indexOf(a) * 93.3} y="34" width="93.3" height="134" />
            ))}
          </g>
        )}
        <g className={`gd-p-ball${shot ? " is-shot" : ""}`}>
          <circle cx="210" cy="218" r="19" />
          <path d="M210 209l8.5 6.2-3.2 10h-10.6l-3.2-10zM210 209v-10M218.5 215.2l9.6-3.2M215.300 225.200l6 8.200M204.700 225.200l-6 8.200M201.500 215.200l-9.600-3.200" />
        </g>
      </svg>
      <div className="gd-penalty-side">
        <div className="gd-penalty-roles" role="group" aria-label={t("Choose your role")}>
          {(["shooter", "keeper"] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={role === r}
              aria-disabled={busy}
              onClick={() => switchRole(r)}
            >
              {r === "shooter" ? t("Take penalties") : t("Be the keeper")}
            </button>
          ))}
        </div>
        <h2 className="ui-h2">
          {role === "shooter" ? t("While you wait: beat the keeper") : t("While you wait: save the penalty")}
        </h2>
        <p className="gd-note">
          {role === "keeper"
            ? t("The striker picks a corner as you dive. Guess right to save it.")
            : t("Just for fun. No wallet, no money, nothing is saved.")}
        </p>
        <div className="ui-actions">
          {AIMS.map((aim) => (
            <button
              key={aim}
              type="button"
              className="ui-btn"
              aria-disabled={busy}
              onClick={() => play(aim)}
            >
              {t(role === "shooter" ? AIM_LABELS[aim] : DIVE_LABELS[aim])}
            </button>
          ))}
        </div>
        <p className="gd-result" role="status">
          {shot && !busy ? (shot.goal ? t("GOAL!") : t("Saved!")) : " "}
        </p>
        <p className="gd-tally">
          {role === "shooter"
            ? t("Goals {value0} of {value1}", { value0: wins, value1: taken })
            : t("Saves {value0} of {value1}", { value0: wins, value1: taken })}
        </p>
      </div>
    </div>
  );
}
