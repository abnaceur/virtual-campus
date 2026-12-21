CREATE TABLE IF NOT EXISTS vc_gateway_attendance_outbox (
    id BIGSERIAL PRIMARY KEY,
    integration_key TEXT NOT NULL UNIQUE,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vc_gateway_attendance_outbox_pending_idx
    ON vc_gateway_attendance_outbox (next_attempt_at, id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS vc_gateway_attendance_outbox_delivered_idx
    ON vc_gateway_attendance_outbox (delivered_at)
    WHERE status = 'delivered';

CREATE TABLE IF NOT EXISTS vc_gateway_attendance_sync_state (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
