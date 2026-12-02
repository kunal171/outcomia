import { ImageResponse } from "next/og";
import { calloutSummary } from "../../../../lib/callout-server";

// Ink & Paper palette. Literal hex: next/og cannot resolve CSS variables.
const COLORS = {
  bg: "#0d0c0a",
  text: "#f3efe6",
  muted: "#a8a194",
  accent: "#ff7a3d",
  yes: "#4fd69e",
  no: "#ff6b78",
} as const;

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "An Outcomia callout";
export const revalidate = 60;

/** The card WhatsApp, X and Telegram show for a callout link. */
export default async function Image({
  params,
}: {
  params: Promise<{ market: string; order: string }>;
}) {
  const { market, order } = await params;
  const s = await calloutSummary(market, order);
  const color = (o?: string) => (o === "YES" ? COLORS.yes : COLORS.no);
  const status =
    s?.state === "open" || s?.state === "partly"
      ? `Take ${s.takerOutcome}: put in ${s.takerCost}, win ${s.payout} ${s.symbol}`
      : s?.state === "taken"
        ? "Taken. Waiting for the result."
        : s?.state === "resolved"
          ? "Settled. See who was right."
          : "This callout is closed.";
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        backgroundColor: COLORS.bg,
        color: COLORS.text,
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", fontSize: 30, color: COLORS.accent }}>
        OUTCOMIA · CALLOUT
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        <div style={{ display: "flex", fontSize: 58, fontWeight: 700 }}>
          {s?.question ?? "Make a call. Send it to a friend."}
        </div>
        {s && (
          <div style={{ display: "flex", fontSize: 46 }}>
            {`${s.caller} says `}
            <span style={{ color: color(s.callerOutcome), margin: "0 14px" }}>
              {s.callerOutcome}
            </span>
            {` at ${s.cents}`}
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          fontSize: 36,
          color:
            s && (s.state === "open" || s.state === "partly")
              ? color(s.takerOutcome)
              : COLORS.muted,
        }}
      >
        {s ? status : "outcomia.xyz"}
      </div>
    </div>,
    size,
  );
}
