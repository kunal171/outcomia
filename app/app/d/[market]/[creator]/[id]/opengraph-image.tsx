import { ImageResponse } from "next/og";
import { challengeSummary } from "../../../../../lib/callout-server";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "An Outcomia challenge";
export const revalidate = 60;

const yes = "#4ade80",
  no = "#fb7185";

/** The card messaging apps show for a challenge link. */
export default async function Image({
  params,
}: {
  params: Promise<{ market: string; creator: string; id: string }>;
}) {
  const { market, creator, id } = await params;
  const s = await challengeSummary(market, creator, id);
  const color = (o?: string) => (o === "YES" ? yes : no);
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        background: "linear-gradient(135deg, #070b16 0%, #1d1535 100%)",
        color: "#eef1ff",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", fontSize: 30, color: "#c4a5ff" }}>
        OUTCOMIA · YOU ARE CHALLENGED
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        <div style={{ display: "flex", fontSize: 58, fontWeight: 700 }}>
          {s?.question ?? "A private challenge"}
        </div>
        {s && (
          <div style={{ display: "flex", fontSize: 46 }}>
            {`${s.creator} says `}
            <span style={{ color: color(s.creatorOutcome), margin: "0 14px" }}>
              {s.creatorOutcome}
            </span>
            {` at ${s.cents}`}
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          fontSize: 36,
          color: s?.open ? color(s.acceptorOutcome) : "#c7cdea",
        }}
      >
        {s
          ? s.open
            ? `Take ${s.acceptorOutcome}: put in ${s.acceptorStake}, win ${s.payout} ${s.symbol}`
            : "This challenge can no longer be accepted."
          : "outcomia.xyz"}
      </div>
    </div>,
    size,
  );
}
