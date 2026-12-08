-- Register a fixture only after both starting XIs are confirmed.
CREATE TABLE gameday_fixtures (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    kickoff TIMESTAMPTZ NOT NULL,
    starters JSONB NOT NULL CHECK (jsonb_typeof(starters) = 'array' AND jsonb_array_length(starters) = 22),
    paired BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX gameday_kickoff_queue ON gameday_fixtures(kickoff) WHERE NOT paired;

CREATE TABLE gameday_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fixture TEXT NOT NULL REFERENCES gameday_fixtures(id),
    owner UUID NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
    players TEXT[] NOT NULL CHECK (cardinality(players) = 11),
    captain TEXT NOT NULL CHECK (captain = ANY(players)),
    mode TEXT NOT NULL CHECK (mode IN ('pool', 'link', 'friend', 'response')),
    recipient UUID REFERENCES users(id),
    auto_match BOOLEAN NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'matched', 'bye', 'expired')),
    opponent UUID REFERENCES gameday_teams(id),
    UNIQUE (fixture, owner),
    UNIQUE (opponent),
    CHECK ((mode = 'friend') = (recipient IS NOT NULL)),
    CHECK ((status = 'matched') = (opponent IS NOT NULL)),
    CHECK (opponent IS DISTINCT FROM id)
);
CREATE INDEX gameday_recipient ON gameday_teams(recipient, fixture) WHERE mode = 'friend';
