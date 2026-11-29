import type { Metadata } from "next";
import { ClubCreatorAdmin } from "../../../components/clubs/club-creator-admin";

export const metadata: Metadata = {
  title: "Club creators · Outcomia",
};

export default function ClubCreatorsPage() {
  return <ClubCreatorAdmin />;
}
