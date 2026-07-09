CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS vc_users (
    id BIGSERIAL PRIMARY KEY,
    user_uuid TEXT NOT NULL UNIQUE,
    email TEXT,
    display_name TEXT NOT NULL,
    avatar_name TEXT,
    first_seen_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    last_room_id TEXT,
    last_world TEXT,
    last_ip_hash TEXT,
    last_user_agent_hash TEXT,
    source TEXT NOT NULL DEFAULT 'pusher',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vc_user_tags (
    id BIGSERIAL PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    tag TEXT NOT NULL,
    source TEXT NOT NULL,
    assigned_by TEXT,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_by TEXT,
    revoked_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE UNIQUE INDEX IF NOT EXISTS vc_user_tags_active_unique
    ON vc_user_tags (user_uuid, tag)
    WHERE is_active = true;

CREATE TABLE IF NOT EXISTS vc_tag_definitions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    description TEXT,
    category TEXT NOT NULL,
    color TEXT NOT NULL,
    text_color TEXT NOT NULL,
    visual_badge_enabled BOOLEAN NOT NULL DEFAULT false,
    system BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vc_attendance_sessions (
    id BIGSERIAL PRIMARY KEY,
    session_id UUID NOT NULL UNIQUE,
    user_uuid TEXT NOT NULL,
    email TEXT,
    display_name TEXT NOT NULL,
    room_id TEXT NOT NULL,
    room_name TEXT,
    world TEXT,
    tab_id TEXT,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    duration_seconds INTEGER,
    close_reason TEXT,
    join_status TEXT NOT NULL,
    is_duplicate_connection BOOLEAN NOT NULL DEFAULT false,
    camera_initial_state BOOLEAN NOT NULL DEFAULT false,
    microphone_initial_state BOOLEAN NOT NULL DEFAULT false,
    last_camera_state BOOLEAN NOT NULL DEFAULT false,
    last_microphone_state BOOLEAN NOT NULL DEFAULT false,
    ip_hash TEXT,
    user_agent_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_user_started_idx
    ON vc_attendance_sessions (user_uuid, started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_room_started_idx
    ON vc_attendance_sessions (world, room_id, started_at DESC);

CREATE TABLE IF NOT EXISTS vc_attendance_daily (
    id BIGSERIAL PRIMARY KEY,
    date DATE NOT NULL,
    user_uuid TEXT NOT NULL,
    email TEXT,
    display_name TEXT NOT NULL,
    world TEXT,
    room_id TEXT NOT NULL,
    sessions_count INTEGER NOT NULL DEFAULT 0,
    total_duration_seconds INTEGER NOT NULL DEFAULT 0,
    first_join_at TIMESTAMPTZ NOT NULL,
    last_leave_at TIMESTAMPTZ,
    active_minutes INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (date, user_uuid, world, room_id)
);

CREATE TABLE IF NOT EXISTS vc_interaction_events (
    id BIGSERIAL PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    event_category TEXT NOT NULL,
    actor_user_uuid TEXT,
    actor_display_name TEXT,
    target_user_uuid TEXT,
    target_display_name TEXT,
    room_id TEXT,
    room_name TEXT,
    world TEXT,
    space_name TEXT,
    group_id TEXT,
    position_x INTEGER,
    position_y INTEGER,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vc_interaction_events_occurred_idx
    ON vc_interaction_events (occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_interaction_events_type_idx
    ON vc_interaction_events (event_category, event_type);

CREATE TABLE IF NOT EXISTS vc_admin_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    admin_user_uuid TEXT,
    admin_email TEXT,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    before_json JSONB,
    after_json JSONB,
    ip_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vc_admin_notes (
    id BIGSERIAL PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    note TEXT NOT NULL,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
