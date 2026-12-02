/** Decorative GameDay scenes. They use theme tokens and no real teams, scores
 * or prices; app/gameday.css animates the `gd-` parts. */
import type { CSSProperties } from "react";

const at = (i: number) => ({ "--i": i }) as CSSProperties;

/** One match page with its markets folding out beneath it. */
export function MatchPageArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      <rect
        className="gd-a-panel"
        x="52"
        y="18"
        width="136"
        height="114"
        rx="12"
      />
      <circle className="gd-a-home" cx="86" cy="44" r="12" />
      <circle className="gd-a-away" cx="154" cy="44" r="12" />
      <path className="gd-a-line" d="M108 44h24" />
      {[70, 88, 106].map((y, i) => (
        <rect
          key={y}
          className="gd-a-row"
          style={at(i)}
          x="66"
          y={y}
          width={108 - i * 18}
          height="10"
          rx="5"
        />
      ))}
    </svg>
  );
}

/** Three outcomes pouring into one book. */
export function OneBookArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      {[
        ["gd-a-home", 34],
        ["gd-a-mid", 75],
        ["gd-a-away", 116],
      ].map(([c, y], i) => (
        <g key={String(c)}>
          <path
            className={`gd-a-flow ${c}`}
            style={at(i)}
            pathLength={1}
            d={`M30 ${y}C100 ${y} 110 75 160 75`}
          />
          <circle className={String(c)} cx="30" cy={Number(y)} r="10" />
        </g>
      ))}
      <rect
        className="gd-a-panel"
        x="158"
        y="44"
        width="58"
        height="62"
        rx="12"
      />
      {[58, 72, 86].map((y, i) => (
        <rect
          key={y}
          className="gd-a-row"
          style={at(i)}
          x="168"
          y={y}
          width="38"
          height="7"
          rx="3.5"
        />
      ))}
    </svg>
  );
}

/** Members around a club's own match. */
export function ClubMatchArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      <circle className="gd-a-ring" cx="120" cy="75" r="50" />
      <g className="gd-a-orbit">
        {Array.from({ length: 6 }, (_, i) => (
          <circle
            key={i}
            className={["gd-a-home", "gd-a-mid", "gd-a-away"][i % 3]}
            cx={120 + 50 * Math.cos((i * Math.PI) / 3)}
            cy={75 + 50 * Math.sin((i * Math.PI) / 3)}
            r="9"
          />
        ))}
      </g>
      <path
        className="gd-a-shield"
        d="M120 46l26 9v20c0 18-12 27-26 33-14-6-26-15-26-33V55z"
      />
      <path className="gd-a-tick" pathLength={1} d="M108 76l9 9 16-18" />
    </svg>
  );
}

/** A whistle, a rule sheet and the review before payout. */
export function ResultArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      <rect
        className="gd-a-panel"
        x="78"
        y="20"
        width="84"
        height="110"
        rx="10"
      />
      {[40, 56, 72].map((y, i) => (
        <rect
          key={y}
          className="gd-a-row"
          style={at(i)}
          x="92"
          y={y}
          width={56 - i * 10}
          height="7"
          rx="3.5"
        />
      ))}
      <circle className="gd-a-stamp" cx="150" cy="106" r="24" />
      <path
        className="gd-a-tick gd-a-tick-ink"
        pathLength={1}
        d="M139 107l8 8 14-17"
      />
    </svg>
  );
}

const SPORTS: [string, string][] = [
  [
    "football",
    "M24 8a16 16 0 1 0 0 32 16 16 0 0 0 0-32zM24 16l7 5-2.6 8h-8.8L17 21zM24 8v8M31 21l8-2M28.4 29l5 7M19.6 29l-5 7M17 21l-8-2",
  ],
  [
    "cricket",
    "M14 34l16-20 6 5-16 20zM14 34l-5 7M35 33a4 4 0 1 0 8 0 4 4 0 0 0-8 0",
  ],
  [
    "basketball",
    "M24 8a16 16 0 1 0 0 32 16 16 0 0 0 0-32zM8 24h32M24 8v32M13 13c6 6 6 16 0 22M35 13c-6 6-6 16 0 22",
  ],
  [
    "tennis",
    "M20 8a12 13 0 1 0 0 26 12 13 0 0 0 0-26zM20 34v8M10 16h20M10 26h20M15 9v24M25 9v24M36 34a4 4 0 1 0 8 0 4 4 0 0 0-8 0",
  ],
];
export function SportIcons() {
  return (
    <div className="gd-sports" aria-hidden="true">
      {SPORTS.map(([name, d], i) => (
        <span
          key={name}
          className={i === 0 ? "is-first" : undefined}
          style={at(i)}
        >
          <svg viewBox="0 0 48 48">
            <path d={d} />
          </svg>
        </span>
      ))}
    </div>
  );
}
