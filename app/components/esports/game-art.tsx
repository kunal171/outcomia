/** Decorative scenes for the game cards: one original illustration per genre,
 * no game's own art. app/esports.css animates the `es-g-` parts. */
import type { CSSProperties } from "react";
import type { EsportsGame } from "../../lib/esports";

const at = (i: number) => ({ "--i": i }) as CSSProperties;

/** Tactical shooter: a crosshair snaps between three targets. */
function Aim() {
  const targets = [
    [62, 70],
    [128, 52],
    [184, 88],
  ];
  return (
    <>
      <path
        className="es-g-wall"
        d="M20 112h200M40 112V78h40v34M150 112V66h52v46"
      />
      {targets.map(([x, y], i) => (
        <g key={x} className="es-g-target" style={at(i)}>
          <circle cx={x} cy={y - 12} r="7" />
          <rect x={x - 8} y={y - 4} width="16" height="22" rx="6" />
        </g>
      ))}
      {targets.map(([x, y], i) => (
        <path
          key={`t${x}`}
          className="es-g-tracer"
          style={at(i)}
          pathLength={1}
          d={`M120 150L${x} ${y - 6}`}
        />
      ))}
      <g className="es-g-crosshair">
        <circle r="11" />
        <path d="M0-18v8M0 10v8M-18 0h8M10 0h8" />
      </g>
      <text className="es-g-hud" x="120" y="24">
        13 : 11
      </text>
    </>
  );
}

/** Site push: smoke clouds bloom and a team slips in behind them. */
function Smoke() {
  return (
    <>
      <path className="es-g-wall" d="M30 30h70v30M140 120h70V90M120 20v40" />
      <rect
        className="es-g-plate"
        x="92"
        y="58"
        width="60"
        height="44"
        rx="8"
      />
      {[
        [96, 60],
        [148, 98],
        [150, 54],
      ].map(([x, y], i) => (
        <circle
          key={x}
          className="es-g-smoke"
          style={at(i)}
          cx={x}
          cy={y}
          r="26"
        />
      ))}
      {Array.from({ length: 4 }, (_, i) => (
        <circle
          key={i}
          className="es-g-runner"
          style={{
            ...at(i),
            offsetPath: `path("M${20 + i * 8} ${130 - i * 4}C70 120 80 96 ${104 + i * 10} ${82 + (i % 2) * 8}")`,
          }}
          r="5"
        />
      ))}
      <path className="es-g-diamond" d="M122 66l10 14-10 14-10-14z" />
    </>
  );
}

/** Three lanes: waves of minions meet between the towers. */
function Lanes() {
  const lanes = ["M32 128V32h176", "M32 128L208 22", "M32 128h176V22"];
  return (
    <>
      <rect
        className="es-g-plate"
        x="24"
        y="14"
        width="192"
        height="122"
        rx="10"
      />
      <path className="es-g-river" d="M24 46C90 70 150 80 216 104" />
      {lanes.map((d) => (
        <path key={d} className="es-g-lane" d={d} />
      ))}
      {lanes.flatMap((d, l) =>
        [0, 1, 2].map((m) => (
          <circle
            key={`${l}${m}`}
            className="es-g-minion es-g-a"
            style={{ ...at(m + l * 3), offsetPath: `path("${d}")` }}
            r="3.5"
          />
        )),
      )}
      {lanes.flatMap((d, l) =>
        [0, 1, 2].map((m) => (
          <circle
            key={`r${l}${m}`}
            className="es-g-minion es-g-b es-g-reverse"
            style={{ ...at(m + l * 3), offsetPath: `path("${d}")` }}
            r="3.5"
          />
        )),
      )}
      <rect
        className="es-g-base es-g-a"
        x="22"
        y="118"
        width="20"
        height="20"
        rx="4"
      />
      <rect
        className="es-g-base es-g-b"
        x="198"
        y="12"
        width="20"
        height="20"
        rx="4"
      />
      {[
        [32, 80],
        [120, 32],
        [120, 75],
        [208, 70],
        [120, 128],
      ].map(([x, y], i) => (
        <rect
          key={i}
          className="es-g-tower"
          style={at(i)}
          x={x - 5}
          y={y - 5}
          width="10"
          height="10"
          rx="2"
        />
      ))}
    </>
  );
}

/** A base core: the crystal turns, shields ring it and its health drains. */
function Core() {
  return (
    <>
      <circle className="es-g-orbit" cx="120" cy="72" r="50" />
      <circle className="es-g-orbit es-g-orbit-2" cx="120" cy="72" r="36" />
      <g className="es-g-crystal">
        <path d="M120 38l22 34-22 34-22-34z" />
        <path className="es-g-facet" d="M120 38v68M98 72h44" />
      </g>
      {Array.from({ length: 3 }, (_, i) => (
        <circle
          key={i}
          className="es-g-shard"
          style={at(i)}
          cx="120"
          cy="22"
          r="5"
        />
      ))}
      <rect
        className="es-g-bar-track"
        x="60"
        y="128"
        width="120"
        height="8"
        rx="4"
      />
      <rect
        className="es-g-bar es-g-bar-drain"
        x="60"
        y="128"
        width="120"
        height="8"
        rx="4"
      />
    </>
  );
}

/** Battle royale: the zone closes and squads outside it drop out. */
function Ring() {
  const squads = [
    [40, 34],
    [200, 40],
    [56, 118],
    [190, 116],
    [124, 20],
    [104, 92],
    [140, 66],
  ];
  return (
    <>
      <rect
        className="es-g-plate"
        x="18"
        y="10"
        width="204"
        height="130"
        rx="10"
      />
      <path
        className="es-g-terrain"
        d="M18 96c40-20 60 10 100-6s70-30 104-10M18 50c50 10 80-24 120-10s60 8 84-6"
      />
      <circle className="es-g-zone" cx="124" cy="74" r="56" />
      <circle className="es-g-zone-next" cx="124" cy="74" r="22" />
      {squads.map(([x, y], i) => (
        <circle
          key={i}
          className="es-g-squad"
          style={at(i)}
          cx={x}
          cy={y}
          r="4.5"
        />
      ))}
    </>
  );
}

/** Fighting game: two fighters trade blows; health bars and a combo pop. */
function Duel() {
  return (
    <>
      <rect
        className="es-g-bar-track"
        x="20"
        y="18"
        width="88"
        height="9"
        rx="3"
      />
      <rect
        className="es-g-bar es-g-bar-left"
        x="20"
        y="18"
        width="88"
        height="9"
        rx="3"
      />
      <rect
        className="es-g-bar-track"
        x="132"
        y="18"
        width="88"
        height="9"
        rx="3"
      />
      <rect
        className="es-g-bar es-g-bar-right"
        x="132"
        y="18"
        width="88"
        height="9"
        rx="3"
      />
      <text className="es-g-hud" x="120" y="27">
        99
      </text>
      <path className="es-g-floor" d="M10 130h220" />
      <g className="es-g-fighter es-g-a">
        <circle cx="86" cy="62" r="10" />
        <rect x="76" y="74" width="20" height="34" rx="8" />
        <path d="M86 108l-10 22M86 108l10 22M94 82l18-4" />
      </g>
      <g className="es-g-fighter es-g-b">
        <circle cx="154" cy="62" r="10" />
        <rect x="144" y="74" width="20" height="34" rx="8" />
        <path d="M154 108l-10 22M154 108l10 22M146 82l-16 8" />
      </g>
      <path
        className="es-g-impact"
        d="M120 66l4 10 10-4-6 9 9 6-11 1 1 11-7-8-7 8 1-11-11-1 9-6-6-9 10 4z"
      />
      <text className="es-g-combo" x="120" y="54">
        3 HIT
      </text>
    </>
  );
}

/** Car football: a car jumps, strikes the ball and it flies into the net. */
function CarBall() {
  return (
    <>
      <path className="es-g-floor" d="M10 128h220" />
      <path
        className="es-g-net"
        d="M200 128V70h26v58M200 84h26M200 98h26M200 112h26M213 70v58"
      />
      <path
        className="es-g-net"
        d="M40 128V70H14v58M14 84h26M14 98h26M14 112h26M27 70v58"
      />
      <g className="es-g-car">
        <path className="es-g-boost" d="M-26 2h-18l6-4-6-4h18z" />
        <rect x="-24" y="-12" width="46" height="14" rx="6" />
        <path d="M-12-12l6-8h16l8 8z" />
        <circle cx="-14" cy="4" r="5" />
        <circle cx="12" cy="4" r="5" />
      </g>
      <g className="es-g-ball">
        <circle r="10" />
        <path d="M-10 0h20M0-10v20" />
      </g>
      <path className="es-g-flash" d="M200 70h26v58h-26z" />
    </>
  );
}

/** Chess: a knight jumps in an L and takes a piece. */
function Board() {
  return (
    <>
      {Array.from({ length: 20 }, (_, i) => {
        const x = i % 5;
        const y = Math.floor(i / 5);
        return (
          <rect
            key={i}
            className={(x + y) % 2 ? "es-g-sq-dark" : "es-g-sq"}
            x={60 + x * 24}
            y={24 + y * 24}
            width="24"
            height="24"
          />
        );
      })}
      <rect className="es-g-path-hint" x="108" y="72" width="24" height="24" />
      <rect
        className="es-g-path-hint es-g-path-2"
        x="132"
        y="48"
        width="24"
        height="24"
      />
      <g className="es-g-taken">
        <circle cx="144" cy="52" r="5" />
        <path d="M137 68h14l-3-12h-8z" />
      </g>
      <g className="es-g-knight">
        <path d="M-8 10h16l-2-6c4-4 4-10 0-14-3-3-9-4-12 0l2 3-5 4 3 3 4-2-4 6z" />
      </g>
      <text className="es-g-hud" x="120" y="138">
        1–0
      </text>
    </>
  );
}

const ARTS = {
  aim: Aim,
  smoke: Smoke,
  lanes: Lanes,
  core: Core,
  ring: Ring,
  duel: Duel,
  carball: CarBall,
  board: Board,
} satisfies Record<EsportsGame["art"], () => React.JSX.Element>;

export function GameArt({ art }: { art: EsportsGame["art"] }) {
  const Art = ARTS[art];
  return (
    <svg
      className={`es-g es-g-${art}`}
      viewBox="0 0 240 150"
      aria-hidden="true"
    >
      <Art />
    </svg>
  );
}

/** Small genre glyphs for the closing row. */
export const GENRE_GLYPHS = [
  "M24 10a14 14 0 1 0 0 28 14 14 0 0 0 0-28zM24 4v10M24 34v10M4 24h10M34 24h10",
  "M8 40V8h32M8 40L40 8M8 40h32V8",
  "M24 6a18 18 0 1 0 0 36 18 18 0 0 0 0-36zM24 16a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
  "M10 34h28M14 34l4-16h12l4 16M18 18l2-8h8l2 8M24 6v4",
  "M8 30h30l4-6-6-6H16l-6 6zM14 36a4 4 0 1 0 0-1M32 36a4 4 0 1 0 0-1",
];
