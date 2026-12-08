import { jsonQuery, query } from "./database.mjs";
import { confirmedStarters, scheduledFixture } from "./football.mjs";

/** Store the feed's schedule independently of Team Picks registration. A
 * repeated poll updates the schedule without replacing a pinned roster. */
export async function discoverFixtures(feed, leagues, now = Date.now()) {
  for (const date of [now, now + 86400000]) {
    const fixtures = (
      await feed("fixtures", {
        date: new Date(date).toISOString().slice(0, 10),
      })
    )
      .map((row) => scheduledFixture(row, leagues))
      .filter(Boolean);
    query(
      `
      INSERT INTO gameday_schedule(id,title,competition,kickoff,home_id,away_id,scheduled)
      SELECT id,title,competition,kickoff,"homeId","awayId",scheduled
      FROM jsonb_to_recordset(:'fixtures'::jsonb)
        AS s(id text,title text,competition text,kickoff timestamptz,"homeId" bigint,"awayId" bigint,scheduled boolean)
      ON CONFLICT (id) DO UPDATE SET
        title=EXCLUDED.title, competition=EXCLUDED.competition, kickoff=EXCLUDED.kickoff,
        home_id=EXCLUDED.home_id, away_id=EXCLUDED.away_id, scheduled=EXCLUDED.scheduled;
    `,
      { fixtures: JSON.stringify(fixtures) },
    );
  }
}

/** Stage paid rosters behind the entry gate until Solana registration has
 * finalized. Free rosters can appear immediately. */
export async function openLineups(feed, { funded, register, report }) {
  const ready = jsonQuery(`
    SELECT json_build_object('id',s.id,'homeId',s.home_id,'awayId',s.away_id,'kickoff',s.kickoff)
    FROM gameday_schedule s LEFT JOIN gameday_fixtures f ON f.id=s.id
    WHERE s.scheduled AND s.kickoff > now() AND s.kickoff <= now() + interval '1 hour'
      AND (f.id IS NULL OR (f.automated AND f.entries_pending AND f.kickoff=s.kickoff
         AND s.home_id=f.source_home_id AND s.away_id=f.source_away_id))
    ORDER BY s.kickoff,s.id;
  `);
  for (const match of ready) {
    try {
      const fixture = match.id.slice(3);
      const starters = confirmedStarters(
        await feed("fixtures/lineups", { fixture }),
        match,
      );
      if (!starters) continue;
      // Recheck the fixture just before pinning; the discovery cache may be
      // older than a postponement or kickoff change.
      const current = (await feed("fixtures", { id: fixture }))[0];
      if (
        current?.fixture?.id !== Number(fixture) ||
        current.fixture.status?.short !== "NS" ||
        current.fixture.timestamp * 1000 !== Date.parse(match.kickoff) ||
        current.teams?.home?.id !== match.homeId ||
        current.teams?.away?.id !== match.awayId
      )
        continue;
      const opened = query(
        `
        INSERT INTO gameday_fixtures(id,title,kickoff,starters,entries_pending,automated,source_home_id,source_away_id)
        SELECT id,title,kickoff,:'starters'::jsonb,:'funded'::boolean,true,home_id,away_id
        FROM gameday_schedule WHERE id=:'id' AND scheduled AND kickoff=:'kickoff'::timestamptz
          AND home_id=:'homeId'::bigint AND away_id=:'awayId'::bigint AND kickoff > clock_timestamp()
        ON CONFLICT (id) DO NOTHING
        RETURNING id;
      `,
        { ...match, starters: JSON.stringify(starters), funded },
      );
      if (
        funded &&
        (opened ||
          query(
            `
        SELECT id FROM gameday_fixtures WHERE id=:'id' AND automated AND entries_pending
          AND starters=:'starters'::jsonb AND kickoff=:'kickoff'::timestamptz
          AND source_home_id=:'homeId'::bigint AND source_away_id=:'awayId'::bigint
          AND kickoff > clock_timestamp();
      `,
            { ...match, starters: JSON.stringify(starters) },
          ))
      )
        await register(match.id);
    } catch (error) {
      report(match.id, error);
    }
  }
}
