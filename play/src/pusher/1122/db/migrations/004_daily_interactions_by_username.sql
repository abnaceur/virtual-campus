DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM vc_users
        WHERE username IS NOT NULL AND trim(username) <> ''
        GROUP BY lower(trim(username))
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Cannot enforce Gateway username uniqueness: duplicate normalized vc_users.username values exist';
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS vc_users_normalized_username_unique_idx
    ON vc_users (lower(trim(username)))
    WHERE username IS NOT NULL AND trim(username) <> '';

ALTER TABLE vc_interaction_events
    ADD COLUMN IF NOT EXISTS actor_username TEXT,
    ADD COLUMN IF NOT EXISTS normalized_actor_username TEXT,
    ADD COLUMN IF NOT EXISTS target_username TEXT,
    ADD COLUMN IF NOT EXISTS normalized_target_username TEXT,
    ADD COLUMN IF NOT EXISTS campus_map_id BIGINT,
    ADD COLUMN IF NOT EXISTS map_slug TEXT,
    ADD COLUMN IF NOT EXISTS cursus_id BIGINT,
    ADD COLUMN IF NOT EXISTS cursus_session_id BIGINT;

UPDATE vc_interaction_events interaction
SET actor_username = users.username,
    normalized_actor_username = lower(trim(users.username))
FROM vc_users users
WHERE interaction.actor_user_uuid = users.user_uuid
  AND interaction.actor_username IS NULL;

UPDATE vc_interaction_events interaction
SET target_username = users.username,
    normalized_target_username = lower(trim(users.username))
FROM vc_users users
WHERE interaction.target_user_uuid = users.user_uuid
  AND interaction.target_username IS NULL;

CREATE INDEX IF NOT EXISTS vc_interaction_events_actor_username_occurred_idx
    ON vc_interaction_events (normalized_actor_username, occurred_at DESC);
CREATE INDEX IF NOT EXISTS vc_interaction_events_event_type_occurred_idx
    ON vc_interaction_events (event_type, occurred_at DESC);
CREATE INDEX IF NOT EXISTS vc_interaction_events_cursus_session_occurred_idx
    ON vc_interaction_events (cursus_session_id, occurred_at DESC);
