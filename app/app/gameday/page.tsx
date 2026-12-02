import { redirect } from "next/navigation";

/** GameDay now has two pages; the old address opens the matches. */
export default function GameDay() {
  redirect("/gameday/live");
}
