"use client";
/** The esports waiting-room games: aim, tracking and reaction. */
import { useState } from "react";
import { useI18n } from "../preferences-provider";
import { AimGame } from "./aim-game";
import { ReactionGame } from "./reaction-game";
import { TrackingGame } from "./tracking-game";

const GAMES = [
  ["aim", "Aim"],
  ["track", "Tracking"],
  ["react", "Reaction"],
] as const;
type Game = (typeof GAMES)[number][0];

export function MiniGames() {
  const { t } = useI18n();
  const [game, setGame] = useState<Game>("aim");
  return (
    <div className="es-mini">
      <div className="es-mini-tabs" role="tablist" aria-label={t("Mini games")}>
        {GAMES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`es-mini-${id}`}
            aria-selected={game === id}
            aria-controls="es-mini-panel"
            onClick={() => setGame(id)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <div
        id="es-mini-panel"
        role="tabpanel"
        aria-labelledby={`es-mini-${game}`}
        className="es-mini-panel"
        key={game}
      >
        {game === "aim" ? (
          <AimGame />
        ) : game === "track" ? (
          <TrackingGame />
        ) : (
          <ReactionGame />
        )}
      </div>
    </div>
  );
}
