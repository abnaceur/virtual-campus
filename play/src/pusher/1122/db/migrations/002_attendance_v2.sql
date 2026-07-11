ALTER TABLE vc_users
    ADD COLUMN IF NOT EXISTS username TEXT,
    ADD COLUMN IF NOT EXISTS cursus_id BIGINT,
    ADD COLUMN IF NOT EXISTS cursus_session_id BIGINT,
    ADD COLUMN IF NOT EXISTS cursus_name TEXT,
    ADD COLUMN IF NOT EXISTS cursus_session_name TEXT;

UPDATE vc_users
SET username = display_name
WHERE username IS NULL;

CREATE INDEX IF NOT EXISTS vc_users_username_lower_idx
    ON vc_users (lower(username));

CREATE INDEX IF NOT EXISTS vc_users_cursus_session_idx
    ON vc_users (cursus_session_id);

ALTER TABLE vc_attendance_sessions
    ADD COLUMN IF NOT EXISTS user_id TEXT,
    ADD COLUMN IF NOT EXISTS username TEXT,
    ADD COLUMN IF NOT EXISTS normalized_username TEXT,
    ADD COLUMN IF NOT EXISTS campus_map_id BIGINT,
    ADD COLUMN IF NOT EXISTS map_slug TEXT,
    ADD COLUMN IF NOT EXISTS map_name TEXT,
    ADD COLUMN IF NOT EXISTS cursus_id BIGINT,
    ADD COLUMN IF NOT EXISTS cursus_name TEXT,
    ADD COLUMN IF NOT EXISTS cursus_session_id BIGINT,
    ADD COLUMN IF NOT EXISTS cursus_session_name TEXT,
    ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS connected_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS identity_source TEXT,
    ADD COLUMN IF NOT EXISTS dimension_source TEXT,
    ADD COLUMN IF NOT EXISTS availability_status INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS staff_badge_enabled BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS position_x INTEGER,
    ADD COLUMN IF NOT EXISTS position_y INTEGER;

UPDATE vc_attendance_sessions
SET user_id = COALESCE(user_id, user_uuid),
    username = COALESCE(username, display_name),
    normalized_username = lower(trim(COALESCE(username, display_name))),
    identity_source = COALESCE(identity_source, 'legacy_display_name'),
    dimension_source = COALESCE(dimension_source, 'legacy_unassigned'),
    last_heartbeat_at = COALESCE(last_heartbeat_at, updated_at),
    last_seen_at = COALESCE(last_seen_at, last_heartbeat_at, updated_at)
WHERE username IS NULL OR user_id IS NULL OR normalized_username IS NULL;

UPDATE vc_attendance_sessions
SET last_seen_at = COALESCE(last_seen_at, last_heartbeat_at, updated_at)
WHERE last_seen_at IS NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'vc_attendance_sessions_user_id_not_empty'
    ) THEN
        ALTER TABLE vc_attendance_sessions
            ADD CONSTRAINT vc_attendance_sessions_user_id_not_empty
            CHECK (user_id IS NULL OR length(trim(user_id)) > 0);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'vc_attendance_sessions_non_negative_duration'
    ) THEN
        ALTER TABLE vc_attendance_sessions
            ADD CONSTRAINT vc_attendance_sessions_non_negative_duration
            CHECK (duration_seconds IS NULL OR duration_seconds >= 0);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'vc_attendance_sessions_disconnect_after_connect'
    ) THEN
        ALTER TABLE vc_attendance_sessions
            ADD CONSTRAINT vc_attendance_sessions_disconnect_after_connect
            CHECK (ended_at IS NULL OR ended_at >= COALESCE(connected_at, started_at));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_attendance_user_id
    ON vc_attendance_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_attendance_user_date
    ON vc_attendance_sessions (user_id, connected_at);

CREATE INDEX IF NOT EXISTS idx_attendance_user_status
    ON vc_attendance_sessions (user_id, join_status);

CREATE INDEX IF NOT EXISTS idx_attendance_cursus_date
    ON vc_attendance_sessions (cursus_session_id, connected_at);

CREATE INDEX IF NOT EXISTS idx_attendance_map_date
    ON vc_attendance_sessions (campus_map_id, connected_at);

CREATE INDEX IF NOT EXISTS idx_attendance_username
    ON vc_attendance_sessions (normalized_username);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_username_started_idx
    ON vc_attendance_sessions (lower(username), started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_map_started_idx
    ON vc_attendance_sessions (campus_map_id, started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_cursus_session_started_idx
    ON vc_attendance_sessions (cursus_session_id, started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_open_heartbeat_idx
    ON vc_attendance_sessions (last_heartbeat_at)
    WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS vc_attendance_user_daily (
    id BIGSERIAL PRIMARY KEY,
    attendance_date DATE NOT NULL,
    timezone TEXT NOT NULL,
    user_uuid TEXT NOT NULL,
    username TEXT NOT NULL,
    email TEXT,
    display_name TEXT,
    first_connected_at TIMESTAMPTZ,
    last_disconnected_at TIMESTAMPTZ,
    unique_connected_seconds INTEGER NOT NULL DEFAULT 0,
    session_count INTEGER NOT NULL DEFAULT 0,
    map_count INTEGER NOT NULL DEFAULT 0,
    cursus_session_count INTEGER NOT NULL DEFAULT 0,
    interaction_count INTEGER NOT NULL DEFAULT 0,
    recalculated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (attendance_date, user_uuid, timezone)
);

CREATE TABLE IF NOT EXISTS vc_attendance_user_daily_dimensions (
    id BIGSERIAL PRIMARY KEY,
    attendance_date DATE NOT NULL,
    timezone TEXT NOT NULL,
    user_uuid TEXT NOT NULL,
    campus_map_id BIGINT,
    map_slug TEXT,
    map_name TEXT,
    cursus_id BIGINT,
    cursus_name TEXT,
    cursus_session_id BIGINT,
    cursus_session_name TEXT,
    unique_connected_seconds INTEGER NOT NULL DEFAULT 0,
    session_count INTEGER NOT NULL DEFAULT 0,
    first_connected_at TIMESTAMPTZ,
    last_disconnected_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS vc_attendance_user_daily_user_date_idx
    ON vc_attendance_user_daily (user_uuid, attendance_date DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_user_daily_username_date_idx
    ON vc_attendance_user_daily (lower(username), attendance_date DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_user_daily_dimensions_map_idx
    ON vc_attendance_user_daily_dimensions (campus_map_id, attendance_date DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_user_daily_dimensions_cursus_session_idx
    ON vc_attendance_user_daily_dimensions (cursus_session_id, attendance_date DESC);
