/** Decorative scenes for the club creation tracks. They use theme tokens and
 * the card's `--track` colour; app/club-tracks.css animates the `ct-` parts. */
import type { ReactNode } from "react";
import type { ClubCreatorTrack } from "../../lib/clubs";

const person = (x: number, y: number, r: number, className = "ct-soft") => (
  <g className={className}>
    <circle cx={x} cy={y} r={r} />
    <path
      d={`M${x - r * 1.8} ${y + r * 3.2}c0-${r * 2.6} ${r * 3.6}-${r * 2.6} ${r * 3.6} 0z`}
    />
  </g>
);
const tick = (x: number, y: number, s = 1) => (
  <path
    className="ct-tick"
    pathLength={1}
    d={`M${x - 9 * s} ${y}l${6 * s} ${7 * s} ${12 * s}-${14 * s}`}
  />
);

const scenes: Record<ClubCreatorTrack, ReactNode> = {
  leaderboard: (
    <>
      <rect
        className="ct-soft ct-rise"
        x="52"
        y="88"
        width="42"
        height="46"
        rx="5"
      />
      <rect
        className="ct-fill ct-rise ct-d1"
        x="99"
        y="66"
        width="42"
        height="68"
        rx="5"
      />
      <rect
        className="ct-soft ct-rise ct-d2"
        x="146"
        y="100"
        width="42"
        height="34"
        rx="5"
      />
      <g className="ct-float">
        <path
          className="ct-solid"
          d="M106 22h28v13a14 14 0 0 1-28 0zM117 48h6v7h7v5h-20v-5h7z"
        />
        <path
          className="ct-line"
          d="M106 26h-8c0 10 4 14 9 14M134 26h8c0 10-4 14-9 14"
        />
      </g>
    </>
  ),
  activeMember: (
    <>
      <rect
        className="ct-panel"
        x="58"
        y="28"
        width="124"
        height="98"
        rx="12"
      />
      <path className="ct-line" d="M58 52h124M84 20v16M156 20v16" />
      {Array.from({ length: 15 }, (_, i) => (
        <rect
          key={i}
          className={[4, 8, 12].includes(i) ? "ct-soft" : "ct-fill ct-pulse"}
          style={{ animationDelay: `${i * 110}ms` }}
          x={73 + (i % 5) * 20}
          y={63 + Math.floor(i / 5) * 20}
          width="14"
          height="14"
          rx="4"
        />
      ))}
    </>
  ),
  forecaster: (
    <>
      <circle className="ct-soft" cx="120" cy="76" r="54" />
      <circle className="ct-panel" cx="120" cy="76" r="38" />
      <circle className="ct-soft" cx="120" cy="76" r="22" />
      <circle className="ct-solid" cx="120" cy="76" r="7" />
      <circle className="ct-line ct-ring" cx="120" cy="76" r="22" />
      <g className="ct-arrow">
        <path className="ct-line ct-strong" d="M120 76l52-46" />
        <path
          className="ct-solid"
          d="M166 35l4-17 13 13-3 2zM168 33l17-2-9 12z"
        />
      </g>
    </>
  ),
  graduatedMember: (
    <>
      {person(72, 92, 10)}
      {person(168, 92, 10)}
      <g className="ct-float">
        {person(120, 68, 15, "ct-fill")}
        <path className="ct-solid" d="M120 30l38 15-38 15-38-15z" />
        <path className="ct-line ct-strong" d="M152 48v20" />
        <circle className="ct-solid" cx="152" cy="71" r="4" />
      </g>
    </>
  ),
  vouched: (
    <>
      <path
        className="ct-line ct-flow"
        d="M60 42L120 88M120 34v54M180 42l-60 46"
      />
      {person(56, 28, 9)}
      {person(120, 18, 9)}
      {person(184, 28, 9)}
      <circle className="ct-solid ct-pulse" cx="120" cy="104" r="25" />
      {tick(120, 104)}
    </>
  ),
  event: (
    <>
      <path
        className="ct-panel"
        d="M50 46h140v20a12 12 0 0 0 0 24v20H50V90a12 12 0 0 0 0-24z"
      />
      <path className="ct-line ct-dash" d="M154 50v56" />
      <path
        className="ct-solid ct-spin"
        d="M104 56l6 14 15 1-11 10 3 15-13-8-13 8 3-15-11-10 15-1z"
      />
      {[
        [44, 24],
        [92, 20],
        [150, 26],
        [196, 34],
        [204, 122],
        [38, 128],
      ].map(([x, y], i) => (
        <rect
          key={x}
          className="ct-fill ct-pulse"
          style={{ animationDelay: `${i * 220}ms` }}
          x={x}
          y={y}
          width="8"
          height="8"
          rx="2"
        />
      ))}
    </>
  ),
  official: (
    <>
      <path className="ct-soft" d="M56 66l64-38 64 38v8H56z" />
      {[68, 98, 128, 158].map((x, i) => (
        <rect
          key={x}
          className={`ct-fill ct-rise ct-d${i % 3}`}
          x={x}
          y="80"
          width="14"
          height="38"
          rx="3"
        />
      ))}
      <rect className="ct-soft" x="54" y="122" width="132" height="10" rx="4" />
      <g className="ct-float">
        <circle className="ct-solid" cx="178" cy="46" r="23" />
        {tick(178, 46)}
      </g>
    </>
  ),
  creator: (
    <>
      <path className="ct-soft" d="M66 66h32l54-30v82L98 92H66z" />
      <path className="ct-fill" d="M66 66h32v26H66z" />
      <path className="ct-fill" d="M78 92h18l6 34H86z" />
      <path className="ct-line ct-strong ct-wave" d="M164 62q9 15 0 30" />
      <path
        className="ct-line ct-strong ct-wave ct-d1"
        d="M176 52q16 25 0 50"
      />
      <path
        className="ct-line ct-strong ct-wave ct-d2"
        d="M188 42q23 35 0 70"
      />
    </>
  ),
  stake: (
    <>
      <g className="ct-float">
        <path className="ct-line ct-strong" d="M98 70V52a22 22 0 0 1 44 0v18" />
        <rect
          className="ct-solid"
          x="84"
          y="68"
          width="72"
          height="56"
          rx="12"
        />
        <circle className="ct-hole" cx="120" cy="91" r="7" />
        <path className="ct-hole" d="M117 93h6l3 16h-12z" />
      </g>
      {[0, 1, 2].map((i) => (
        <g key={i} className={`ct-drop ct-d${i}`}>
          <ellipse
            className="ct-panel"
            cx="46"
            cy={122 - i * 13}
            rx="22"
            ry="8"
          />
          <ellipse
            className="ct-panel"
            cx="194"
            cy={122 - i * 13}
            rx="22"
            ry="8"
          />
        </g>
      ))}
    </>
  ),
};

export function ClubTrackArt({ track }: { track: ClubCreatorTrack }) {
  return (
    <svg className="ct-art" viewBox="0 0 240 150" aria-hidden="true">
      {scenes[track]}
    </svg>
  );
}

/** A clubhouse with its members in orbit. */
export function ClubHeroArt() {
  return (
    <svg
      className="ct-art ct-hero-art"
      viewBox="0 0 360 280"
      aria-hidden="true"
    >
      <circle className="ct-line ct-dash" cx="180" cy="140" r="122" />
      <circle className="ct-line ct-dash" cx="180" cy="140" r="88" />
      <g className="ct-orbit">
        {[0, 1, 2].map((i) => (
          <circle
            key={i}
            className={`ct-orb ct-orb-${i}`}
            cx="180"
            cy="18"
            r="11"
            transform={`rotate(${i * 120} 180 140)`}
          />
        ))}
      </g>
      <g className="ct-orbit ct-orbit-back">
        {[0, 1].map((i) => (
          <circle
            key={i}
            className={`ct-orb ct-orb-${i + 3}`}
            cx="180"
            cy="52"
            r="7"
            transform={`rotate(${i * 180 + 50} 180 140)`}
          />
        ))}
      </g>
      <g className="ct-float">
        <path className="ct-solid" d="M180 76l64 46H116z" />
        <rect
          className="ct-panel"
          x="126"
          y="122"
          width="108"
          height="76"
          rx="6"
        />
        <rect
          className="ct-fill"
          x="166"
          y="150"
          width="28"
          height="48"
          rx="4"
        />
        <rect
          className="ct-soft"
          x="140"
          y="138"
          width="16"
          height="18"
          rx="3"
        />
        <rect
          className="ct-soft"
          x="204"
          y="138"
          width="16"
          height="18"
          rx="3"
        />
        <path className="ct-line ct-strong" d="M180 76V44" />
        <path className="ct-fill ct-flag" d="M180 44h34l-9 9 9 9h-34z" />
      </g>
    </svg>
  );
}
