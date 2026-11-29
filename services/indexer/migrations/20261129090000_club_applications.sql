-- Applications to open a club through a track that needs human review. The
-- on-chain grant is the permission; these rows only record the request and the
-- decision. Contact details are visible to the applicant and protocol admins.
CREATE TABLE club_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wallet TEXT NOT NULL,
    track TEXT NOT NULL CHECK (track IN ('official','creator','event','graduatedMember','vouched')),
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
    link TEXT NOT NULL CHECK (link LIKE 'https://%' AND char_length(link) <= 200),
    statement TEXT NOT NULL CHECK (char_length(statement) BETWEEN 20 AND 1000),
    contact TEXT NOT NULL CHECK (char_length(contact) BETWEEN 3 AND 120),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
    note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
    decided_by TEXT,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status IN ('approved','rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX club_applications_one_pending ON club_applications(user_id) WHERE status = 'pending';
CREATE INDEX club_applications_user ON club_applications(user_id, created_at DESC);
CREATE INDEX club_applications_queue ON club_applications(status, created_at);
