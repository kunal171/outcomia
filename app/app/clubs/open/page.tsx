import type { Metadata } from "next";
import { ClubOwnerTracks } from "../../../components/clubs/club-owner-tracks";

export const metadata: Metadata = { title: "Open a club · Outcomia" };

export default function OpenClubPage() {
  return <ClubOwnerTracks />;
}
