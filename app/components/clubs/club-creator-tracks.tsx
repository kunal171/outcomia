"use client";
/** Club creation tracks: how a wallet qualifies to open clubs, and the badge a
 * club shows for its creator's track (docs/roadmap.md). The program enforces
 * the grant; these components only explain it. */
import { useI18n } from "../preferences-provider";
import {
  CLUB_CREATOR_TRACKS,
  creatorTrackLabel,
  type ClubAccount,
} from "../../lib/clubs";

export function ClubCreatorTracks() {
  const { t } = useI18n();
  return (
    <div className="club-tracks">
      <p className="ui-notice" role="status">
        {t(
          "Opening a club needs approval. Qualify through one of these tracks and an Outcomia admin approves your wallet.",
        )}
      </p>
      <ul className="ui-list">
        {CLUB_CREATOR_TRACKS.map(([key, label, rule]) => (
          <li className="ui-row" key={key}>
            <div>
              <p className="ui-row-title">{t(label)}</p>
              <p className="ui-row-meta">{t(rule)}</p>
            </div>
          </li>
        ))}
      </ul>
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
