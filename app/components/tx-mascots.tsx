/** Original mascots for the transaction panel. Each shares the same parts
 * (figure, arms, face, props), so app/transactions.css can animate any of
 * them by stage: curious while checking, waving at the wallet, hopping
 * while sending, jumping on success and drooping on failure. Decorative. */
import type { CSSProperties, ReactNode } from "react";
import type { TransactionStage } from "../lib/transactions/status";

function Face({
  x,
  y,
  gap = 10,
  r = 3,
  light = false,
}: {
  x: number;
  y: number;
  gap?: number;
  r?: number;
  /** Light features for faces drawn on a dark screen. */
  light?: boolean;
}) {
  const l = x - gap / 2,
    rr = x + gap / 2;
  return (
    <g className={`m-face${light ? " m-face-light" : ""}`}>
      <g className="m-eyes">
        <circle cx={l} cy={y} r={r} />
        <circle cx={rr} cy={y} r={r} />
        <circle className="m-glint" cx={l + r / 3} cy={y - r / 3} r={r / 3} />
        <circle className="m-glint" cx={rr + r / 3} cy={y - r / 3} r={r / 3} />
      </g>
      <g className="m-eyes-happy">
        <path d={`M${l - r} ${y + 1}q${r} ${-r * 1.7} ${2 * r} 0`} />
        <path d={`M${rr - r} ${y + 1}q${r} ${-r * 1.7} ${2 * r} 0`} />
      </g>
      <path
        className="m-mouth m-mouth-smile"
        d={`M${x - 4} ${y + 6}q4 4 8 0`}
      />
      <ellipse
        className="m-mouth m-mouth-o"
        cx={x}
        cy={y + 7.5}
        rx="2"
        ry="2.6"
      />
      <path className="m-mouth m-mouth-sad" d={`M${x - 4} ${y + 9}q4 -4 8 0`} />
    </g>
  );
}

/** Orbi: a round robot with a visor and an antenna. */
function Orbi() {
  return (
    <>
      <path className="m-line" d="M40 24V14" />
      <circle className="m-accent m-antenna" cx="40" cy="12" r="3.2" />
      <rect
        className="m-main m-arm-l"
        x="11"
        y="42"
        width="9"
        height="15"
        rx="4.5"
      />
      <rect
        className="m-main m-arm-r"
        x="60"
        y="42"
        width="9"
        height="15"
        rx="4.5"
      />
      <circle className="m-main" cx="40" cy="46" r="22" />
      <ellipse className="m-visor" cx="40" cy="43" rx="15" ry="10" />
      <Face x={40} y={42} light />
    </>
  );
}

/** Pip: a wide-eyed owl. */
function Pip() {
  return (
    <>
      <path className="m-main" d="M24 30l3-13 8 9zM56 30l-3-13-8 9z" />
      <ellipse className="m-shade m-arm-l" cx="19" cy="50" rx="6" ry="11" />
      <ellipse className="m-shade m-arm-r" cx="61" cy="50" rx="6" ry="11" />
      <ellipse className="m-main" cx="40" cy="48" rx="21" ry="23" />
      <ellipse className="m-accent" cx="40" cy="57" rx="12" ry="11" />
      <circle className="m-white" cx="33" cy="40" r="7" />
      <circle className="m-white" cx="47" cy="40" r="7" />
      <path className="m-beak" d="M40 45l-3 4h6z" />
      <path className="m-shade" d="M33 70h5v3h-5zM42 70h5v3h-5z" />
      <Face x={40} y={40} gap={14} r={3.2} />
    </>
  );
}

/** Blip: a friendly ghost. */
function Blip() {
  return (
    <>
      <ellipse className="m-shade m-arm-l" cx="19" cy="50" rx="5" ry="4" />
      <ellipse className="m-shade m-arm-r" cx="61" cy="50" rx="5" ry="4" />
      <path
        className="m-main"
        d="M20 44a20 20 0 0 1 40 0v22l-5 4-5-4-5 4-5-4-5 4-5-4-5 4-5-4z"
      />
      <circle className="m-blush" cx="30" cy="48" r="3" />
      <circle className="m-blush" cx="50" cy="48" r="3" />
      <Face x={40} y={41} />
    </>
  );
}

/** Cubo: a cube with a screen for a face. */
function Cubo() {
  return (
    <>
      <path className="m-line" d="M40 22v-6" />
      <rect
        className="m-accent m-antenna"
        x="36"
        y="11"
        width="8"
        height="6"
        rx="2"
      />
      <rect className="m-shade" x="29" y="64" width="7" height="8" rx="2" />
      <rect className="m-shade" x="44" y="64" width="7" height="8" rx="2" />
      <rect
        className="m-main m-arm-l"
        x="11"
        y="40"
        width="9"
        height="15"
        rx="4.5"
      />
      <rect
        className="m-main m-arm-r"
        x="60"
        y="40"
        width="9"
        height="15"
        rx="4.5"
      />
      <rect className="m-main" x="20" y="22" width="40" height="44" rx="9" />
      <rect className="m-visor" x="25" y="28" width="30" height="23" rx="5" />
      <Face x={40} y={38} light />
    </>
  );
}

/** Zap: a little rocket. */
function Zap() {
  return (
    <>
      <path className="m-flame" d="M33 64q7 16 14 0q-7 5-14 0z" />
      <path className="m-shade m-arm-l" d="M27 50l-9 14h10z" />
      <path className="m-shade m-arm-r" d="M53 50l9 14h-10z" />
      <path
        className="m-main"
        d="M40 9c12 8 16 22 16 37v18H24V46c0-15 4-29 16-37z"
      />
      <circle className="m-accent" cx="40" cy="38" r="10" />
      <Face x={40} y={37} gap={7} r={2.4} />
    </>
  );
}

/** Shade = the body colour pulled toward black, so it stays darker in both themes. */
const SHADE = "color-mix(in srgb, var(--m-main) 72%, rgb(var(--shadow-rgb)))";

/** Body, shade and accent are theme tokens, so each mascot flips with the theme. */
const MASCOTS: {
  name: string;
  colors: [string, string, string];
  draw: () => ReactNode;
}[] = [
  {
    name: "orbi",
    colors: ["rgb(var(--hue-2-rgb))", SHADE, "rgb(var(--hue-3-rgb))"],
    draw: Orbi,
  },
  {
    name: "pip",
    colors: ["rgb(var(--hue-4-rgb))", SHADE, "var(--hero-ink)"],
    draw: Pip,
  },
  {
    name: "blip",
    colors: ["rgb(var(--hue-6-rgb))", SHADE, "rgb(var(--hue-5-rgb))"],
    draw: Blip,
  },
  {
    name: "cubo",
    colors: ["rgb(var(--hue-3-rgb))", SHADE, "var(--accent)"],
    draw: Cubo,
  },
  {
    name: "zap",
    colors: ["rgb(var(--hue-5-rgb))", SHADE, "var(--hero-ink)"],
    draw: Zap,
  },
];

export function TxMascot({
  index,
  stage,
}: {
  index: number;
  stage: TransactionStage;
}) {
  const mascot = MASCOTS[index % MASCOTS.length];
  const [main, shade, accent] = mascot.colors;
  return (
    <svg
      className="txm"
      data-mascot={mascot.name}
      data-stage={stage}
      viewBox="0 0 80 80"
      aria-hidden="true"
      style={
        {
          "--m-main": main,
          "--m-shade": shade,
          "--m-accent": accent,
        } as CSSProperties
      }
    >
      <ellipse className="m-ground" cx="40" cy="76" rx="18" ry="3" />
      <g className="m-speed">
        <path d="M2 34h12M0 46h10M4 58h12" />
      </g>
      <g className="m-figure">{mascot.draw()}</g>
      <g className="m-dots">
        <circle cx="62" cy="16" r="2" />
        <circle cx="68" cy="11" r="2.4" />
        <circle cx="75" cy="5" r="2.8" />
      </g>
      <g className="m-wallet">
        <rect x="64" y="22" width="15" height="11" rx="2.5" />
        <path d="M74 27.5h5" />
      </g>
      <path
        className="m-sweat"
        d="M62 20c3 4 4 6 2 8a3 3 0 0 1-4-3c0-2 1-3 2-5z"
      />
      <g className="m-confetti">
        {[
          [10, 8],
          [22, 2],
          [58, 4],
          [70, 12],
          [6, 22],
          [74, 26],
          [34, 0],
          [48, 6],
        ].map(([x, y], i) => (
          <rect
            key={i}
            x={x}
            y={y}
            width="3.5"
            height="5"
            rx="1"
            style={{ "--i": i } as CSSProperties}
          />
        ))}
      </g>
    </svg>
  );
}
