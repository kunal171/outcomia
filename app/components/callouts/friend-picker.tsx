"use client";
/** Pick a friend by Outcomia username or display name, or paste a Solana
 * wallet address. Matches appear as you type; arrow keys and Enter work. */
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { PublicKey } from "@solana/web3.js";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { searchProfiles, type Profile } from "../../lib/graphql/social";
import { useI18n } from "../preferences-provider";

export interface PickedFriend {
  wallet: string;
  /** Profile username, when picked from the list. */
  username?: string;
}

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
const asWallet = (text: string) => {
  try {
    return new PublicKey(text.trim()).toBase58();
  } catch {
    return null;
  }
};

export function FriendPicker({
  onChange,
}: {
  onChange: (friend: PickedFriend | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<PickedFriend | null>(null);
  const [matches, setMatches] = useState<Profile[]>([]);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);

  // A pasted address needs no search; anything else searches profiles.
  useEffect(() => {
    const query = text.trim();
    if (picked || !INDEXER_ENABLED || query.length < 2 || asWallet(query)) {
      setMatches([]);
      setSearching(false);
      return;
    }
    let dead = false;
    setSearching(true);
    const timer = setTimeout(() => {
      searchProfiles(query)
        .then((rows) => {
          if (dead) return;
          setMatches(rows.filter((p) => p.wallet));
          setActive(0);
        })
        .catch(() => !dead && setMatches([]))
        .finally(() => !dead && setSearching(false));
    }, 250);
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [text, picked]);

  function type(value: string) {
    setText(value);
    setPicked(null);
    const wallet = asWallet(value);
    onChange(wallet ? { wallet } : null);
  }
  function choose(p: Profile) {
    const friend = { wallet: p.wallet!, username: p.username };
    setPicked(friend);
    setText(`@${p.username}`);
    setMatches([]);
    onChange(friend);
  }
  function keys(e: KeyboardEvent) {
    if (!matches.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % matches.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + matches.length) % matches.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(matches[active]);
    } else if (e.key === "Escape") {
      setMatches([]);
    }
  }

  const query = text.trim();
  const open = matches.length > 0;
  const nothing =
    !picked &&
    !searching &&
    query.length >= 2 &&
    !asWallet(query) &&
    matches.length === 0;
  return (
    <div className="friend-picker">
      <input
        className="callout-address"
        placeholder={t("Friend's username or Solana wallet address")}
        aria-label={t("Friend's username or Solana wallet address")}
        value={text}
        onChange={(e) => type(e.target.value)}
        onKeyDown={keys}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
      />
      {open && (
        <ul className="friend-list" id={`${id}-list`} role="listbox">
          {matches.map((p, i) => (
            <li
              key={p.wallet}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(p);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span
                className="friend-avatar"
                style={{ background: `hsl(${p.avatarHue} 70% 60%)` }}
                aria-hidden="true"
              >
                {(p.displayName || p.username).slice(0, 1).toUpperCase()}
              </span>
              <span className="friend-names">
                <strong>@{p.username}</strong>
                {p.displayName && <small>{p.displayName}</small>}
              </span>
              <span className="friend-wallet">{short(p.wallet!)}</span>
            </li>
          ))}
        </ul>
      )}
      {picked?.username && (
        <p className="friend-picked" role="status">
          {t("Sending to @{value0} · {value1}", {
            value0: picked.username,
            value1: short(picked.wallet),
          })}
        </p>
      )}
      {nothing && (
        <p className="callout-note" role="alert">
          {t(
            "No Outcomia user matches that. Paste their wallet address instead.",
          )}
        </p>
      )}
    </div>
  );
}
