import {
  POSITIONS,
  countPositions,
  POSITION_LIMITS,
} from "../../../lib/team-pick.ts";

const API_HOST = "v3.football.api-sports.io";
const RAPID_API_HOST = "api-football-v1.p.rapidapi.com";
const providerPositions = { G: "GK", D: "DEF", M: "MID", F: "FWD" };

function providerId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/** Always send the API key to one of the provider's known HTTPS endpoints. */
export function footballFeed(
  { API_FOOTBALL_KEY: key, API_FOOTBALL_HOST: host = API_HOST },
  fetcher = fetch,
) {
  if (!key || ![API_HOST, RAPID_API_HOST].includes(host))
    throw new Error(
      "Configure API_FOOTBALL_KEY and a supported API_FOOTBALL_HOST.",
    );
  const headers =
    host === RAPID_API_HOST
      ? { "x-rapidapi-key": key, "x-rapidapi-host": host }
      : { "x-apisports-key": key };
  return async (path, params) => {
    const prefix = host === RAPID_API_HOST ? "v3/" : "";
    const response = await fetcher(
      `https://${host}/${prefix}${path}?${new URLSearchParams(params)}`,
      { headers, redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    if (!response.ok) throw new Error(`API-Football HTTP ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data.response) || Object.keys(data.errors ?? {}).length)
      throw new Error(
        "API-Football rejected the request or sent an invalid response.",
      );
    return data.response;
  };
}

/** Normalize only the configured leagues. NS is the provider's scheduled,
 * pre-kickoff status. Rows that change state also update the schedule. */
export function scheduledFixture(row, leagues) {
  const { fixture, league, teams } = row ?? {};
  if (
    !leagues.has(league?.id) ||
    !providerId(fixture?.id) ||
    !providerId(fixture.timestamp) ||
    fixture.timestamp > 253402300799 ||
    !providerId(teams?.home?.id) ||
    !providerId(teams?.away?.id) ||
    teams.home.id === teams.away.id ||
    [teams.home.name, teams.away.name, league.name].some(
      (name) => typeof name !== "string" || !name.trim(),
    )
  )
    return null;
  return {
    id: `af-${fixture.id}`,
    title: Array.from(`${teams.home.name.trim()} v ${teams.away.name.trim()}`)
      .slice(0, 120)
      .join(""),
    competition: league.name,
    kickoff: new Date(fixture.timestamp * 1000).toISOString(),
    homeId: teams.home.id,
    awayId: teams.away.id,
    scheduled: fixture.status?.short === "NS",
  };
}

/** Accept only the provider's two starting elevens. Keep a stable order since
 * Solana commits to the roster order and stores XIs as a 22-slot bit mask. */
export function confirmedStarters(rows, { homeId, awayId }) {
  if (rows.length !== 2) return null;
  const starters = [];
  for (const [club, id] of [
    ["home", homeId],
    ["away", awayId],
  ]) {
    const lineup = rows.find((row) => row?.team?.id === id)?.startXI;
    if (!Array.isArray(lineup) || lineup.length !== 11) return null;
    const clubStarters = [];
    for (const slot of lineup) {
      const player = slot?.player;
      if (
        !providerId(player?.id) ||
        typeof player.name !== "string" ||
        !player.name.trim() ||
        Array.from(player.name.trim()).length > 100 ||
        !Number.isInteger(player.number) ||
        player.number < 1 ||
        player.number > 999 ||
        !Object.hasOwn(providerPositions, player.pos)
      )
        return null;
      clubStarters.push({
        id: String(player.id),
        name: player.name.trim(),
        number: player.number,
        position: providerPositions[player.pos],
        club,
      });
    }
    if (clubStarters.filter((player) => player.position === "GK").length !== 1)
      return null;
    clubStarters.sort((a, b) => Number(a.id) - Number(b.id));
    starters.push(...clubStarters);
  }
  if (new Set(starters.map((player) => player.id)).size !== 22) return null;
  const counts = countPositions(starters);
  return POSITIONS.every(
    (position) => counts[position] >= POSITION_LIMITS[position].min,
  )
    ? starters
    : null;
}
