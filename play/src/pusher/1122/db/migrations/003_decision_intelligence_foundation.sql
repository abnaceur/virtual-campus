CREATE TABLE IF NOT EXISTS vc_analytics_hourly (
    bucket_start TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(64) NOT NULL,
    campus_map_id BIGINT NOT NULL DEFAULT -1,
    map_slug TEXT,
    cursus_id BIGINT,
    cursus_session_id BIGINT NOT NULL DEFAULT -1,
    tag_slug TEXT NOT NULL DEFAULT '',
    unique_users INTEGER NOT NULL DEFAULT 0,
    peak_concurrent_users INTEGER NOT NULL DEFAULT 0,
    connected_seconds BIGINT NOT NULL DEFAULT 0,
    session_count INTEGER NOT NULL DEFAULT 0,
    successful_join_count INTEGER NOT NULL DEFAULT 0,
    failed_join_count INTEGER NOT NULL DEFAULT 0,
    expired_session_count INTEGER NOT NULL DEFAULT 0,
    duplicate_session_count INTEGER NOT NULL DEFAULT 0,
    interaction_count INTEGER NOT NULL DEFAULT 0,
    unique_interactors INTEGER NOT NULL DEFAULT 0,
    staff_connected_seconds BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (
        bucket_start,
        timezone,
        campus_map_id,
        cursus_session_id,
        tag_slug
    )
);

CREATE INDEX IF NOT EXISTS vc_analytics_hourly_bucket_idx
    ON vc_analytics_hourly (bucket_start DESC);

CREATE INDEX IF NOT EXISTS vc_analytics_hourly_map_bucket_idx
    ON vc_analytics_hourly (campus_map_id, bucket_start DESC);

CREATE INDEX IF NOT EXISTS vc_analytics_hourly_cursus_session_bucket_idx
    ON vc_analytics_hourly (cursus_session_id, bucket_start DESC);

CREATE TABLE IF NOT EXISTS vc_learner_engagement_daily (
    attendance_date DATE NOT NULL,
    timezone VARCHAR(64) NOT NULL,
    user_uuid TEXT NOT NULL,
    cursus_id BIGINT,
    cursus_session_id BIGINT,
    connected_seconds INTEGER NOT NULL DEFAULT 0,
    active_session_count INTEGER NOT NULL DEFAULT 0,
    successful_join_count INTEGER NOT NULL DEFAULT 0,
    failed_join_count INTEGER NOT NULL DEFAULT 0,
    duplicate_session_count INTEGER NOT NULL DEFAULT 0,
    interaction_count INTEGER NOT NULL DEFAULT 0,
    unique_peer_count INTEGER NOT NULL DEFAULT 0,
    staff_interaction_count INTEGER NOT NULL DEFAULT 0,
    map_count INTEGER NOT NULL DEFAULT 0,
    first_connected_at TIMESTAMPTZ,
    last_disconnected_at TIMESTAMPTZ,
    longest_session_seconds INTEGER NOT NULL DEFAULT 0,
    attendance_target_met BOOLEAN NOT NULL DEFAULT false,
    calculated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (attendance_date, timezone, user_uuid)
);

CREATE INDEX IF NOT EXISTS vc_learner_engagement_daily_user_date_idx
    ON vc_learner_engagement_daily (user_uuid, attendance_date DESC);

CREATE INDEX IF NOT EXISTS vc_learner_engagement_daily_cursus_session_date_idx
    ON vc_learner_engagement_daily (cursus_session_id, attendance_date DESC);

CREATE TABLE IF NOT EXISTS vc_learner_risk_snapshots (
    id UUID PRIMARY KEY,
    calculated_for_date DATE NOT NULL,
    timezone VARCHAR(64) NOT NULL,
    user_uuid TEXT NOT NULL,
    cursus_session_id BIGINT NOT NULL DEFAULT -1,
    risk_score SMALLINT NOT NULL,
    risk_level VARCHAR(32) NOT NULL,
    risk_factors JSONB NOT NULL,
    metrics JSONB NOT NULL,
    model_version VARCHAR(32) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (
        calculated_for_date,
        timezone,
        user_uuid,
        cursus_session_id,
        model_version
    )
);

CREATE INDEX IF NOT EXISTS vc_learner_risk_snapshots_user_date_idx
    ON vc_learner_risk_snapshots (user_uuid, calculated_for_date DESC);

CREATE INDEX IF NOT EXISTS vc_learner_risk_snapshots_level_date_idx
    ON vc_learner_risk_snapshots (risk_level, calculated_for_date DESC);

CREATE TABLE IF NOT EXISTS vc_learner_interventions (
    id UUID PRIMARY KEY,
    user_uuid TEXT NOT NULL,
    cursus_session_id BIGINT,
    risk_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    intervention_type TEXT NOT NULL,
    status TEXT NOT NULL,
    priority TEXT NOT NULL,
    note TEXT NOT NULL,
    assigned_admin_uuid TEXT,
    due_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    resolution_note TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vc_learner_interventions_user_status_idx
    ON vc_learner_interventions (user_uuid, status);

CREATE INDEX IF NOT EXISTS vc_learner_interventions_cursus_session_status_idx
    ON vc_learner_interventions (cursus_session_id, status);

CREATE TABLE IF NOT EXISTS vc_dashboard_settings (
    setting_key VARCHAR(128) PRIMARY KEY,
    setting_value JSONB NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vc_assigned_learners (
    user_uuid TEXT NOT NULL,
    username TEXT,
    email TEXT,
    display_name TEXT,
    cursus_id BIGINT,
    cursus_session_id BIGINT NOT NULL DEFAULT -1,
    source VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    assigned_at TIMESTAMPTZ,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_uuid, cursus_session_id)
);

CREATE INDEX IF NOT EXISTS vc_assigned_learners_cursus_session_status_idx
    ON vc_assigned_learners (cursus_session_id, status);

CREATE INDEX IF NOT EXISTS vc_assigned_learners_cursus_status_idx
    ON vc_assigned_learners (cursus_id, status);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_started_idx
    ON vc_attendance_sessions (started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_connected_idx
    ON vc_attendance_sessions (connected_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_ended_idx
    ON vc_attendance_sessions (ended_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_join_status_started_idx
    ON vc_attendance_sessions (join_status, started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_room_started_plain_idx
    ON vc_attendance_sessions (room_id, started_at DESC);

CREATE INDEX IF NOT EXISTS vc_attendance_sessions_open_idx
    ON vc_attendance_sessions (ended_at)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS vc_interaction_events_actor_occurred_idx
    ON vc_interaction_events (actor_user_uuid, occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_interaction_events_target_occurred_idx
    ON vc_interaction_events (target_user_uuid, occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_interaction_events_category_occurred_idx
    ON vc_interaction_events (event_category, occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_interaction_events_room_occurred_idx
    ON vc_interaction_events (room_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_interaction_events_group_occurred_idx
    ON vc_interaction_events (group_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS vc_users_last_seen_idx
    ON vc_users (last_seen_at DESC);

CREATE INDEX IF NOT EXISTS vc_users_email_lower_idx
    ON vc_users (lower(email));

CREATE INDEX IF NOT EXISTS vc_user_tags_active_tag_idx
    ON vc_user_tags (tag, user_uuid)
    WHERE is_active = true;
