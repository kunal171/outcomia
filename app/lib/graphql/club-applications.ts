/** Club track progress and applications, kept by the indexer. Approval itself
 * is the on-chain grant an admin signs; the indexer only records it. */
import { graphql } from "./client";
import type { Profile } from "./social";
import type { ClubCreatorTrack } from "../clubs";

/** Tracks measured from trade history, and tracks an admin reviews. */
export const MEASURED_TRACKS = [
  "leaderboard",
  "activeMember",
  "forecaster",
] as const satisfies readonly ClubCreatorTrack[];
export const REVIEWED_TRACKS = {
  official: "OFFICIAL",
  creator: "CREATOR",
  event: "EVENT",
  graduatedMember: "GRADUATED_MEMBER",
  vouched: "VOUCHED",
} as const satisfies Partial<Record<ClubCreatorTrack, string>>;
export type MeasuredTrack = (typeof MEASURED_TRACKS)[number];
export type ReviewedTrack = keyof typeof REVIEWED_TRACKS;
export const isMeasured = (track: string): track is MeasuredTrack =>
  (MEASURED_TRACKS as readonly string[]).includes(track);
export const isReviewed = (track: string): track is ReviewedTrack =>
  Object.hasOwn(REVIEWED_TRACKS, track);

export type ClubProgress = {
  wallet: string;
  profile: Pick<Profile, "username" | "displayName"> | null;
  seasonRank: number | null;
  seasonProfit: string;
  seasonTrades: number;
  seasonMarkets: number;
  ageDays: number;
  activeWeeks: number;
  trades: number;
  markets: number;
  volume: string;
  decided: number;
  wins: number;
} & Record<MeasuredTrack, boolean>;
export type ClubApplication = {
  id: string;
  wallet: string;
  track: ReviewedTrack;
  name: string;
  link: string;
  statement: string;
  contact: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  note: string;
  createdAt: string;
  granted: boolean;
  profile: Pick<Profile, "username" | "displayName"> | null;
};
export type ApplicationDraft = Pick<
  ClubApplication,
  "name" | "link" | "statement" | "contact"
>;

const PROGRESS =
  "wallet profile{username displayName} seasonRank seasonProfit seasonTrades seasonMarkets ageDays activeWeeks trades markets volume decided wins leaderboard activeMember forecaster";
const APPLICATION =
  "id wallet track name link statement contact status note createdAt granted profile{username displayName}";

/** The signed-in wallet's progress; null if it never traded. */
export const myClubProgress = async () =>
  (
    await graphql<{ myClubProgress: ClubProgress | null }>(
      `{myClubProgress{${PROGRESS}}}`,
    )
  ).myClubProgress;
export const myClubApplications = async () =>
  (
    await graphql<{ myClubApplications: ClubApplication[] }>(
      `{myClubApplications{${APPLICATION}}}`,
    )
  ).myClubApplications;
export const submitClubApplication = async (
  track: ReviewedTrack,
  draft: ApplicationDraft,
) =>
  graphql(
    `
      mutation ($input: ClubApplicationInput!) {
        submitClubApplication(input: $input) {
          id
        }
      }
    `,
    { input: { track: REVIEWED_TRACKS[track], ...draft } },
  );
export const withdrawClubApplication = () =>
  graphql(`
    mutation {
      withdrawClubApplication
    }
  `);

/** Admins: pending applications, and wallets that qualify without a grant. */
export const clubApplications = async () =>
  (
    await graphql<{ clubApplications: ClubApplication[] }>(
      `{clubApplications{${APPLICATION}}}`,
    )
  ).clubApplications;
export const qualifiedClubWallets = async () =>
  (
    await graphql<{ qualifiedClubWallets: ClubProgress[] }>(
      `{qualifiedClubWallets{${PROGRESS}}}`,
    )
  ).qualifiedClubWallets;
export const decideClubApplication = (
  id: string,
  approve: boolean,
  note: string,
) =>
  graphql(
    `
      mutation ($id: ID!, $approve: Boolean!, $note: String) {
        decideClubApplication(id: $id, approve: $approve, note: $note) {
          id
        }
      }
    `,
    { id, approve, note },
  );

export type ProgressStep = {
  label: string;
  value: string;
  goal: string;
  done: boolean;
};
/** What the wallet has and needs for a measured track. The limits mirror
 * services/indexer/src/api/graphql/club_applications.rs. */
export function progressSteps(
  track: MeasuredTrack,
  p: ClubProgress,
): ProgressStep[] {
  const count = (label: string, value: number, goal: number) => ({
    label,
    value: String(value),
    goal: String(goal),
    done: value >= goal,
  });
  if (track === "leaderboard")
    return [
      count("Season trades", p.seasonTrades, 20),
      count("Season markets resolved", p.seasonMarkets, 10),
      {
        label: "Season profit",
        value: `$${p.seasonProfit}`,
        goal: "> $0",
        done: Number(p.seasonProfit) > 0,
      },
      {
        label: "Season rank",
        value: p.seasonRank === null ? "—" : `#${p.seasonRank}`,
        goal: "#25",
        done: p.seasonRank !== null && p.seasonRank <= 25,
      },
    ];
  if (track === "activeMember")
    return [
      count("Days since first trade", p.ageDays, 30),
      count("Active weeks of the last 4", p.activeWeeks, 3),
      count("Trades", p.trades, 40),
      count("Markets traded", p.markets, 15),
      {
        label: "Volume",
        value: `$${p.volume}`,
        goal: "$500",
        done: Number(p.volume) >= 500,
      },
    ];
  const rate = p.decided ? Math.floor((p.wins * 100) / p.decided) : 0;
  return [
    count("Resolved markets", p.decided, 30),
    {
      label: "Markets won",
      value: `${rate}%`,
      goal: "60%",
      done: p.decided > 0 && p.wins * 100 >= p.decided * 60,
    },
  ];
}
