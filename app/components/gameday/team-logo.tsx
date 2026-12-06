/** A club crest from ESPN: the dark-background version on the dark theme,
 * the standard one on the light theme (switched in CSS). Decorative: the
 * club's name is always next to it. */
import type { TeamLogo as Logo } from "../../lib/gameday-fixtures";

export function TeamLogo({ logo }: { logo: Logo | null }) {
  if (!logo) return <span className="gd-logo" aria-hidden="true" />;
  return (
    <span className="gd-logo" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="gd-logo-on-dark"
        src={logo.onDark}
        alt=""
        loading="lazy"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="gd-logo-on-light"
        src={logo.onLight}
        alt=""
        loading="lazy"
      />
    </span>
  );
}
