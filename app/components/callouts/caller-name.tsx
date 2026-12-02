"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { getProfiles, type Profile } from "../../lib/graphql/social";
import { profileHref, shortAddress, WalletAvatar } from "../social/social-ui";

/** The caller's profile name next to their short wallet address, so a friend
 * can tell who sent it. Without a profile, only the address shows. */
export function CallerName({ wallet }: { wallet: string }) {
  const [profile, setProfile] = useState<{
    wallet: string;
    value: Profile | null;
  }>();
  useEffect(() => {
    if (!INDEXER_ENABLED) return;
    let live = true;
    getProfiles([wallet])
      .then((rows) => {
        if (live) setProfile({ wallet, value: rows[0] ?? null });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wallet]);
  const p = profile?.wallet === wallet ? profile.value : null;
  const name = p?.displayName || (p ? `@${p.username}` : null);
  return (
    <Link className="caller-name" href={profileHref(wallet, p)}>
      <WalletAvatar wallet={wallet} hue={p?.avatarHue} size={22} />
      {name ? (
        <>
          <strong>{name}</strong> <small>{shortAddress(wallet)}</small>
        </>
      ) : (
        <strong>{shortAddress(wallet)}</strong>
      )}
    </Link>
  );
}
