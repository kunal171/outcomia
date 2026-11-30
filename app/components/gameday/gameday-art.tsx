/** Decorative GameDay scenes. They use theme tokens and no real teams, scores
 * or prices; app/gameday.css animates the `gd-` parts. */
import type { CSSProperties } from "react";
import { useI18n } from "../preferences-provider";

const at = (i: number) => ({ "--i": i }) as CSSProperties;

/** Rows of spectators, each lighting up in a wave across the stand. */
function Crowd() {
  return (
    <g className="gd-crowd">
      {[0, 1, 2, 3].flatMap((row) =>
        Array.from({ length: 34 }, (_, i) => (
          <circle
            key={`${row}-${i}`}
            className={`gd-fan gd-fan-${(i * 7 + row * 3) % 5}`}
            style={at(i + row * 2)}
            cx={42 + i * 19 + (row % 2) * 9}
            cy={128 + row * 13}
            r={3.6}
          />
        )),
      )}
    </g>
  );
}

function Floodlight({ x, flip = false }: { x: number; flip?: boolean }) {
  return (
    <g
      className="gd-tower"
      transform={`translate(${x} 0)${flip ? " scale(-1 1)" : ""}`}
    >
      <path className="gd-beam" d="M0 44 L330 470 L90 470 Z" />
      <path className="gd-pole" d="M0 60V196" />
      <rect className="gd-lamp-box" x="-24" y="30" width="48" height="30" rx="5" />
      {[-14, 0, 14].map((dx, i) => (
        <circle key={dx} className="gd-lamp" style={at(i)} cx={dx} cy="45" r="5" />
      ))}
    </g>
  );
}

/** A floodlit pitch: the ball curves into the net and the padlock closes. */
export function StadiumArt() {
  const { t } = useI18n();
  return (
    <div
      className="gd-stadium"
      role="img"
      aria-label={t(
        "Illustration: a ball curves into the net and a padlock closes",
      )}
    >
      <svg viewBox="0 0 720 460" aria-hidden="true">
        <defs>
          <linearGradient id="gd-beam" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--gd-light)" stopOpacity="0.42" />
            <stop offset="1" stopColor="var(--gd-light)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="gd-grass" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--gd-grass-far)" />
            <stop offset="1" stopColor="var(--gd-grass-near)" />
          </linearGradient>
          <clipPath id="gd-pitch">
            <path d="M120 210H600L760 470H-40Z" />
          </clipPath>
        </defs>
        <path className="gd-stand" d="M0 118Q360 70 720 118V206H0Z" />
        <Crowd />
        <path className="gd-rail" d="M0 196H720" />
        <g clipPath="url(#gd-pitch)">
          <rect x="-40" y="206" width="800" height="270" fill="url(#gd-grass)" />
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
        <Floodlight x={70} />
        <Floodlight x={650} flip />
        <g className="gd-goal">
          <path className="gd-net" d="M270 214V126H450V214M270 150H450M270 172H450M270 194H450M300 126V214M330 126V214M360 126V214M390 126V214M420 126V214" />
          <path className="gd-post" d="M266 216V122H454V216" />
        </g>
        <path
          className="gd-trail"
          pathLength={1}
          d="M150 420C230 250 320 120 418 164"
        />
        <ellipse className="gd-shadow" cx="0" cy="0" rx="15" ry="5" />
        <g className="gd-ball">
          <circle r="15" />
          <path d="M0-7l6.6 4.8-2.5 7.8h-8.2l-2.5-7.8zM0-7v-8M6.6-2.2l7.6-2.5M4.1 5.6l4.7 6.4M-4.1 5.6l-4.7 6.4M-6.6-2.2l-7.6-2.5" />
        </g>
        {Array.from({ length: 12 }, (_, i) => (
          <path
            key={i}
            className="gd-spark"
            style={at(i)}
            d="M0-16V-30"
            transform={`translate(418 164) rotate(${i * 30})`}
          />
        ))}
      </svg>
      <div className="gd-lock" aria-hidden="true">
        <svg viewBox="0 0 64 72">
          <path className="gd-shackle" d="M18 34V22a14 14 0 0 1 28 0v12" />
          <rect x="10" y="32" width="44" height="34" rx="9" />
          <path className="gd-keyhole" d="M32 44v10" />
        </svg>
      </div>
    </div>
  );
}

/** One match page with its markets folding out beneath it. */
export function MatchPageArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      <rect className="gd-a-panel" x="52" y="18" width="136" height="114" rx="12" />
      <circle className="gd-a-home" cx="86" cy="44" r="12" />
      <circle className="gd-a-away" cx="154" cy="44" r="12" />
      <path className="gd-a-line" d="M108 44h24" />
      {[70, 88, 106].map((y, i) => (
        <rect key={y} className="gd-a-row" style={at(i)} x="66" y={y} width={108 - i * 18} height="10" rx="5" />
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
      <rect className="gd-a-panel" x="158" y="44" width="58" height="62" rx="12" />
      {[58, 72, 86].map((y, i) => (
        <rect key={y} className="gd-a-row" style={at(i)} x="168" y={y} width="38" height="7" rx="3.5" />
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
      <path className="gd-a-shield" d="M120 46l26 9v20c0 18-12 27-26 33-14-6-26-15-26-33V55z" />
      <path className="gd-a-tick" pathLength={1} d="M108 76l9 9 16-18" />
    </svg>
  );
}

/** A whistle, a rule sheet and the review before payout. */
export function ResultArt() {
  return (
    <svg className="gd-art" viewBox="0 0 240 150" aria-hidden="true">
      <rect className="gd-a-panel" x="78" y="20" width="84" height="110" rx="10" />
      {[40, 56, 72].map((y, i) => (
        <rect key={y} className="gd-a-row" style={at(i)} x="92" y={y} width={56 - i * 10} height="7" rx="3.5" />
      ))}
      <circle className="gd-a-stamp" cx="150" cy="106" r="24" />
      <path className="gd-a-tick gd-a-tick-ink" pathLength={1} d="M139 107l8 8 14-17" />
    </svg>
  );
}

const SPORTS: [string, string][] = [
  ["football", "M24 8a16 16 0 1 0 0 32 16 16 0 0 0 0-32zM24 16l7 5-2.6 8h-8.8L17 21zM24 8v8M31 21l8-2M28.4 29l5 7M19.6 29l-5 7M17 21l-8-2"],
  ["cricket", "M14 34l16-20 6 5-16 20zM14 34l-5 7M35 33a4 4 0 1 0 8 0 4 4 0 0 0-8 0"],
  ["basketball", "M24 8a16 16 0 1 0 0 32 16 16 0 0 0 0-32zM8 24h32M24 8v32M13 13c6 6 6 16 0 22M35 13c-6 6-6 16 0 22"],
  ["tennis", "M20 8a12 13 0 1 0 0 26 12 13 0 0 0 0-26zM20 34v8M10 16h20M10 26h20M15 9v24M25 9v24M36 34a4 4 0 1 0 8 0 4 4 0 0 0-8 0"],
];
export function SportIcons() {
  return (
    <div className="gd-sports" aria-hidden="true">
      {SPORTS.map(([name, d], i) => (
        <span key={name} className={i === 0 ? "is-first" : undefined} style={at(i)}>
          <svg viewBox="0 0 48 48">
            <path d={d} />
          </svg>
        </span>
      ))}
    </div>
  );
}
