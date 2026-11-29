/** What the open-a-club page says about each creation track. Keep it in step
 * with docs/roadmap.md; admins check these rules by hand. */
import type { ClubCreatorTrack } from "./clubs";

export const CLUB_TRACK_GROUPS: {
  title: string;
  tracks: ClubCreatorTrack[];
}[] = [
  {
    title: "Prove your skill",
    tracks: ["leaderboard", "activeMember", "forecaster"],
  },
  {
    title: "Grow in the community",
    tracks: ["graduatedMember", "vouched", "event"],
  },
  { title: "Bring your credentials", tracks: ["official", "creator", "stake"] },
];
/** Tracks that need something the app does not offer yet. */
export const CLUB_TRACKS_LATER: ClubCreatorTrack[] = ["stake"];
export const CLUB_TRACK_POINTS: Record<ClubCreatorTrack, string[]> = {
  leaderboard: [
    "Top 25 by realized profit in a 30-day season, or top 10 in a category",
    "At least 20 trades in 10 resolved markets",
    "Realized profit above zero",
  ],
  activeMember: [
    "Account at least 30 days old",
    "Active in 3 of the last 4 weeks",
    "At least 40 trades across 15 markets and $500 volume",
  ],
  forecaster: [
    "Traded in at least 30 resolved markets",
    "Brier score of 0.20 or lower; lower means more accurate",
  ],
  graduatedMember: [
    "Club member for at least 60 days",
    "Top 3 by club profit, or top 10% in clubs over 30 members",
    "Endorsed by the club owner",
  ],
  vouched: [
    "3 vouchers who each qualified on another track at least 60 days ago",
    "If your club is penalized within 90 days, they cannot vouch for 180 days",
  ],
  event: [
    "A tournament, election or conference lasting at most 60 days",
    "The club closes 7 days after the event",
  ],
  official: [
    "A business, team, media outlet, DAO or community",
    "Proof: a domain record, an official social post or a DAO signature",
  ],
  creator: [
    "10,000+ followers on one platform",
    "Account at least one year old",
  ],
  stake: [
    "$1,000 locked, separate from the club deposit",
    "30-day unlock period",
    "At least 14 days and 10 trades of activity",
  ],
};
