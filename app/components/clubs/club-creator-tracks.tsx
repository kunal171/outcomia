"use client";
/** The invitation to qualify as a club owner, and the badge a club shows for
 * its creator's track. The program enforces the grant. */
import Link from "next/link";
import { useI18n } from "../preferences-provider";
import { creatorTrackLabel, type ClubAccount } from "../../lib/clubs";
import { ClubHeroArt } from "./club-track-art";

export function ClubOwnerInvite() {
  const { t } = useI18n();
  return (
    <div className="ct-invite">
      <div className="ct-stage">
        <ClubHeroArt />
      </div>
      <p className="club-help">
        {t("Opening a club needs approval. There are nine ways to qualify.")}
      </p>
      <Link className="ui-btn ui-btn-primary ui-btn-block" href="/clubs/open">
        {t("See how to qualify")}
      </Link>
    </div>
  );
}

export function ClubTrackBadge({
  track,
}: {
  track: ClubAccount["creatorTrack"];
}) {
  const { t } = useI18n();
  const label = creatorTrackLabel(track);
  if (!label) return null;
  return (
    <span className="ui-badge ui-badge-yes" title={t("Creator track")}>
      {t(label)}
    </span>
  );
}
