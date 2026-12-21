import fs from "fs";
import path from "path";
import type { Pool, PoolClient } from "pg";
import pg from "pg";
import type {
    AttendanceDashboard,
    CampusAdminAuditLog,
    CampusAttendanceSession,
    CampusDailyAttendance,
    CampusDashboardSummary,
    CursusSessionAttendanceSummary,
    CampusInteractionEvent,
    CampusKnownUser,
    MapAttendanceSummary,
    CampusTagDefinition,
    UserAttendanceCalendar,
    UserAttendanceDayDetail,
    UserAttendanceSummary,
    CampusUserTag,
    CampusHourlyActivityAggregate,
    DashboardSetting,
    LearnerDailyEngagement,
    LearnerIntervention,
    LearnerRiskSnapshot,
    AssignedLearnerRosterEntry,
    GatewayAttendanceDailyRecord,
    GatewayAttendanceOutboxItem,
} from "../../analytics/AnalyticsTypes";
import type {
    AnalyticsRepository,
    CampusAttendanceFilter,
    CampusInteractionFilter,
    CampusUserFilter,
} from "../../analytics/AnalyticsRepository";
import {
    affectedLocalDates,
    aggregateDailyAttendance,
    aggregateGatewayAttendance,
    localDateStartUtc,
    mergeIntervals,
    splitIntervalByLocalDate,
} from "../../analytics/AttendanceAggregation";
import { ATTENDANCE_SESSION_STALE_AFTER_SECONDS, VC_REPORT_TIMEZONE } from "../../../enums/EnvironmentVariable";
import { PREDEFINED_1122_TAGS } from "../../tags/TagDefinitions";
import { InMemoryAnalyticsRepository } from "./InMemoryAnalyticsRepository";

const { Pool: PgPool } = pg;

type RowRecord = Record<string, unknown>;

export class PostgresAnalyticsRepository implements AnalyticsRepository {
    private readonly pool: Pool;

    public constructor(connectionString: string) {
        this.pool = new PgPool({ connectionString });
    }

    public async initialise(): Promise<void> {
        const migrationsDirectory = path.join(__dirname, "../migrations");
        const migrations = fs
            .readdirSync(migrationsDirectory)
            .filter((file) => file.endsWith(".sql"))
            .sort();
        for (const migrationFile of migrations) {
            await this.pool.query(fs.readFileSync(path.join(migrationsDirectory, migrationFile), "utf8"));
        }
        await this.backfillAttendanceV2IfNeeded();
        await this.backfillGatewayAttendanceOutboxIfNeeded();
        await this.seedTagDefinitions(PREDEFINED_1122_TAGS);
    }

    public async upsertUser(user: CampusKnownUser): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_users
                (user_uuid, username, email, display_name, avatar_name, cursus_id, cursus_session_id, cursus_name,
                 cursus_session_name, first_seen_at, last_seen_at, last_room_id, last_world, last_ip_hash,
                 last_user_agent_hash, source)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
             ON CONFLICT (user_uuid) DO UPDATE SET
                username = EXCLUDED.username,
                email = EXCLUDED.email,
                display_name = EXCLUDED.display_name,
                avatar_name = EXCLUDED.avatar_name,
                cursus_id = EXCLUDED.cursus_id,
                cursus_session_id = EXCLUDED.cursus_session_id,
                cursus_name = EXCLUDED.cursus_name,
                cursus_session_name = EXCLUDED.cursus_session_name,
                last_seen_at = EXCLUDED.last_seen_at,
                last_room_id = EXCLUDED.last_room_id,
                last_world = EXCLUDED.last_world,
                last_ip_hash = EXCLUDED.last_ip_hash,
                last_user_agent_hash = EXCLUDED.last_user_agent_hash,
                updated_at = now()`,
            [
                user.userUuid,
                user.username,
                user.email,
                user.displayName,
                user.avatarName,
                user.cursusId,
                user.cursusSessionId,
                user.cursusName,
                user.cursusSessionName,
                user.firstSeenAt,
                user.lastSeenAt,
                user.lastRoomId,
                user.lastWorld,
                user.lastIpHash,
                user.lastUserAgentHash,
                user.source,
            ]
        );
    }

    public async startSession(session: CampusAttendanceSession): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_attendance_sessions
                (session_id, user_uuid, user_id, username, normalized_username, email, display_name, room_id, room_name, world, campus_map_id,
                 map_slug, map_name, cursus_id, cursus_name, cursus_session_id, cursus_session_name, tab_id,
                 started_at, last_heartbeat_at, identity_source, dimension_source, join_status,
                 is_duplicate_connection, camera_initial_state, microphone_initial_state, last_camera_state,
                 last_microphone_state, availability_status, tags, staff_badge_enabled, last_seen_at,
                 position_x, position_y, ip_hash, user_agent_hash)
             VALUES ($1,$2,$2,$3,lower(trim($3)),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34)
             ON CONFLICT (session_id) DO NOTHING`,
            [
                session.sessionId,
                session.userUuid,
                session.username,
                session.email,
                session.displayName,
                session.roomId,
                session.roomName,
                session.world,
                session.campusMapId,
                session.mapSlug,
                session.mapName,
                session.cursusId,
                session.cursusName,
                session.cursusSessionId,
                session.cursusSessionName,
                session.tabId,
                session.startedAt,
                session.lastHeartbeatAt,
                session.identitySource,
                session.dimensionSource,
                session.joinStatus,
                session.isDuplicateConnection,
                session.cameraInitialState,
                session.microphoneInitialState,
                session.lastCameraState,
                session.lastMicrophoneState,
                session.availabilityStatus,
                session.tags,
                session.staffBadgeEnabled,
                session.lastSeenAt,
                session.position?.x,
                session.position?.y,
                session.ipHash,
                session.userAgentHash,
            ]
        );
    }

    public async markSessionJoined(sessionId: string): Promise<void> {
        await this.pool.query(
            "UPDATE vc_attendance_sessions SET join_status = 'connected', connected_at = COALESCE(connected_at, now()), last_heartbeat_at = now(), updated_at = now() WHERE session_id = $1 AND ended_at IS NULL",
            [sessionId]
        );
    }

    public async heartbeatSession(sessionId: string, patch: Partial<CampusAttendanceSession>): Promise<void> {
        const result = await this.pool.query(
            `WITH updated AS (
                UPDATE vc_attendance_sessions
                SET last_camera_state = COALESCE($2, last_camera_state),
                    last_microphone_state = COALESCE($3, last_microphone_state),
                    last_heartbeat_at = COALESCE($4, last_heartbeat_at),
                    availability_status = COALESCE($5::integer, availability_status),
                    last_seen_at = COALESCE($6, $4, last_seen_at, last_heartbeat_at, updated_at),
                    tags = COALESCE($7::text[], tags),
                    staff_badge_enabled = COALESCE($8, staff_badge_enabled),
                    position_x = COALESCE($9, position_x),
                    position_y = COALESCE($10, position_y),
                    updated_at = now()
                WHERE session_id = $1 AND ended_at IS NULL
                RETURNING user_uuid, COALESCE(connected_at, started_at) AS started_at, last_seen_at
             )
             UPDATE vc_users
             SET last_seen_at = GREATEST(vc_users.last_seen_at, updated.last_seen_at)
             FROM updated
             WHERE vc_users.user_uuid = updated.user_uuid
             RETURNING updated.user_uuid, updated.started_at, updated.last_seen_at`,
            [
                sessionId,
                patch.lastCameraState,
                patch.lastMicrophoneState,
                patch.lastHeartbeatAt,
                patch.availabilityStatus,
                patch.lastSeenAt,
                patch.tags,
                patch.staffBadgeEnabled,
                patch.position?.x,
                patch.position?.y,
            ]
        );
        const row = result.rows[0];
        if (row?.last_seen_at) {
            const dates = affectedLocalDates(row.started_at, row.last_seen_at, VC_REPORT_TIMEZONE);
            await this.recalculateUserDates(row.user_uuid, dates, VC_REPORT_TIMEZONE);
        }
    }

    public async closeSession(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const result = await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET ended_at = $2,
                 close_reason = $3,
                 duration_seconds = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($2 - COALESCE(connected_at, started_at))))::int),
                 join_status = 'closed',
                 updated_at = now()
             WHERE session_id = $1 AND ended_at IS NULL
             RETURNING *`,
            [sessionId, endedAt, reason]
        );
        const row = result.rows[0];
        if (row) {
            const start = (row.connected_at as Date | undefined) ?? (row.started_at as Date);
            const dates = affectedLocalDates(start, row.ended_at as Date, VC_REPORT_TIMEZONE);
            await this.recalculateUserDates(row.user_uuid, dates, VC_REPORT_TIMEZONE);
        }
    }

    public async markSessionFailed(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const result = await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET ended_at = $2,
                 close_reason = $3,
                 duration_seconds = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($2 - started_at)))::int),
                 join_status = 'failed',
                 updated_at = now()
             WHERE session_id = $1 AND ended_at IS NULL
             RETURNING user_uuid, COALESCE(connected_at, started_at) AS started_at, ended_at`,
            [sessionId, endedAt, reason]
        );
        const row = result.rows[0];
        if (row) {
            await this.recalculateUserDates(
                row.user_uuid,
                affectedLocalDates(row.started_at, row.ended_at, VC_REPORT_TIMEZONE),
                VC_REPORT_TIMEZONE
            );
        }
    }

    public async getLiveSessions(): Promise<CampusAttendanceSession[]> {
        const result = await this.pool.query("SELECT * FROM vc_attendance_sessions WHERE ended_at IS NULL");
        return result.rows.map(rowToSession);
    }

    public async listSessions(filter: CampusAttendanceFilter): Promise<CampusAttendanceSession[]> {
        const result = await this.pool.query(
            `SELECT * FROM vc_attendance_sessions
             WHERE ($1::timestamptz IS NULL OR started_at >= $1)
               AND ($2::timestamptz IS NULL OR started_at <= $2)
               AND ($3::text IS NULL OR user_uuid = $3)
               AND ($4::text IS NULL OR room_id = $4)
               AND ($5::text IS NULL OR world = $5)
               AND ($6::text IS NULL OR lower(username) = lower($6))
               AND ($7::boolean = false OR ended_at IS NULL)
               AND ($8::bigint IS NULL OR campus_map_id = $8)
               AND ($9::text IS NULL OR map_slug = $9)
               AND ($10::bigint IS NULL OR cursus_id = $10)
               AND ($11::bigint IS NULL OR cursus_session_id = $11)
             ORDER BY started_at DESC
             LIMIT $12 OFFSET $13`,
            [
                filter.from,
                filter.to,
                filter.userUuid,
                filter.roomId,
                filter.world,
                filter.username,
                !!filter.activeOnly,
                filter.campusMapId,
                filter.mapSlug,
                filter.cursusId,
                filter.cursusSessionId,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToSession);
    }

    public async *streamAttendanceSessions(
        filter: Omit<CampusAttendanceFilter, "limit" | "offset">
    ): AsyncIterable<CampusAttendanceSession> {
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
            const page = await this.listSessions({ ...filter, limit: pageSize, offset });
            yield* page;
            if (page.length < pageSize) {
                break;
            }
        }
    }

    public async listDailyAttendance(filter: CampusAttendanceFilter): Promise<CampusDailyAttendance[]> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        if (hasDimensionFilter(filter)) {
            const result = await this.pool.query(
                `SELECT d.attendance_date,
                        d.timezone,
                        d.user_uuid,
                        max(base.username) AS username,
                        max(base.email) AS email,
                        max(base.display_name) AS display_name,
                        count(DISTINCT d.campus_map_id) FILTER (WHERE d.campus_map_id IS NOT NULL)::int AS map_count,
                        count(DISTINCT d.cursus_session_id) FILTER (WHERE d.cursus_session_id IS NOT NULL)::int AS cursus_session_count,
                        sum(d.unique_connected_seconds)::int AS unique_connected_seconds,
                        sum(d.session_count)::int AS session_count,
                        min(d.first_connected_at) AS first_connected_at,
                        max(d.last_disconnected_at) AS last_disconnected_at
                 FROM vc_attendance_user_daily_dimensions d
                 JOIN vc_attendance_user_daily base
                   ON base.attendance_date = d.attendance_date
                  AND base.user_uuid = d.user_uuid
                  AND base.timezone = d.timezone
                 WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                   AND ($2::date IS NULL OR d.attendance_date <= $2)
                   AND ($3::text IS NULL OR d.user_uuid = $3)
                   AND ($4::text IS NULL OR lower(base.username) = lower($4))
                   AND ($12::text IS NULL OR lower(d.user_uuid || ' ' || COALESCE(base.username,'') || ' ' || COALESCE(base.email,'') || ' ' || COALESCE(base.display_name,'')) LIKE '%' || lower($12) || '%')
                   AND d.timezone = $5
                   AND ($8::bigint IS NULL OR d.campus_map_id = $8)
                   AND ($9::text IS NULL OR d.map_slug = $9)
                   AND ($10::bigint IS NULL OR d.cursus_id = $10)
                   AND ($11::bigint IS NULL OR d.cursus_session_id = $11)
                 GROUP BY d.attendance_date, d.timezone, d.user_uuid
                 ORDER BY d.attendance_date DESC, max(base.username) ASC
                 LIMIT $6 OFFSET $7`,
                [
                    filter.from?.toISOString().slice(0, 10),
                    filter.to?.toISOString().slice(0, 10),
                    filter.userUuid,
                    filter.username,
                    timezone,
                    filter.limit,
                    filter.offset,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                    filter.search,
                ]
            );
            return result.rows.map((row) => ({
                date: row.attendance_date.toISOString().slice(0, 10),
                timezone: row.timezone,
                userUuid: row.user_uuid,
                username: row.username,
                email: row.email,
                displayName: row.display_name,
                sessionsCount: Number(row.session_count ?? 0),
                mapCount: Number(row.map_count ?? 0),
                cursusSessionCount: Number(row.cursus_session_count ?? 0),
                totalDurationSeconds: Number(row.unique_connected_seconds ?? 0),
                firstJoinAt: row.first_connected_at,
                lastLeaveAt: row.last_disconnected_at,
                activeMinutes: Math.ceil(Number(row.unique_connected_seconds ?? 0) / 60),
            }));
        }
        const result = await this.pool.query(
            `SELECT * FROM vc_attendance_user_daily
             WHERE ($1::date IS NULL OR attendance_date >= $1)
               AND ($2::date IS NULL OR attendance_date <= $2)
               AND ($3::text IS NULL OR user_uuid = $3)
               AND ($4::text IS NULL OR lower(username) = lower($4))
               AND ($8::text IS NULL OR lower(user_uuid || ' ' || COALESCE(username,'') || ' ' || COALESCE(email,'') || ' ' || COALESCE(display_name,'')) LIKE '%' || lower($8) || '%')
               AND timezone = $5
             ORDER BY attendance_date DESC, username ASC
             LIMIT $6 OFFSET $7`,
            [
                filter.from?.toISOString().slice(0, 10),
                filter.to?.toISOString().slice(0, 10),
                filter.userUuid,
                filter.username,
                timezone,
                filter.limit,
                filter.offset,
                filter.search,
            ]
        );
        return result.rows.map((row) => ({
            date: row.attendance_date.toISOString().slice(0, 10),
            timezone: row.timezone,
            userUuid: row.user_uuid,
            username: row.username,
            email: row.email,
            displayName: row.display_name,
            sessionsCount: row.session_count,
            mapCount: row.map_count,
            cursusSessionCount: row.cursus_session_count,
            totalDurationSeconds: row.unique_connected_seconds,
            firstJoinAt: row.first_connected_at,
            lastLeaveAt: row.last_disconnected_at,
            activeMinutes: Math.ceil(Number(row.unique_connected_seconds ?? 0) / 60),
        }));
    }

    public async *streamAttendanceReport(
        filter: Omit<CampusAttendanceFilter, "limit" | "offset">
    ): AsyncIterable<CampusDailyAttendance> {
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
            const page = await this.listDailyAttendance({ ...filter, limit: pageSize, offset });
            yield* page;
            if (page.length < pageSize) {
                break;
            }
        }
    }

    public async recalculateUserDates(userUuid: string, dates: string[], timezone: string): Promise<void> {
        const uniqueDates = Array.from(new Set(dates)).sort();
        for (const date of uniqueDates) {
            const start = localDateStartUtc(date, timezone);
            const end = localDateStartUtc(nextDate(date), timezone);
            const sessions = await this.loadSessionsForAggregation(userUuid, start, end);
            const rows = aggregateDailyAttendance(sessions, timezone).filter((row) => row.date === date);
            const row = rows[0];
            const gatewayRows = aggregateGatewayAttendance(sessions, timezone).filter(
                (attendance) => attendance.attendanceDate === date
            );
            const client = await this.pool.connect();

            try {
                await client.query("BEGIN");
                await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [
                    userUuid,
                    `${date}:${timezone}`,
                ]);
                const correctionRows = await this.gatewayAttendanceCorrections(
                    userUuid,
                    date,
                    timezone,
                    gatewayRows,
                    client
                );
                await client.query(
                    "DELETE FROM vc_attendance_user_daily_dimensions WHERE user_uuid = $1 AND attendance_date = $2 AND timezone = $3",
                    [userUuid, date, timezone]
                );
                if (!row) {
                    await client.query(
                        "DELETE FROM vc_attendance_user_daily WHERE user_uuid = $1 AND attendance_date = $2 AND timezone = $3",
                        [userUuid, date, timezone]
                    );
                    await this.enqueueGatewayAttendance(correctionRows, client);
                    await client.query("COMMIT");
                    continue;
                }

                const mapCount = new Set(
                    sessions
                        .filter((session) => session.campusMapId !== undefined)
                        .map((session) => session.campusMapId)
                ).size;
                const cursusSessionCount = new Set(
                    sessions
                        .filter((session) => session.cursusSessionId !== undefined)
                        .map((session) => session.cursusSessionId)
                ).size;

                await client.query(
                    `INSERT INTO vc_attendance_user_daily
                        (attendance_date, timezone, user_uuid, username, email, display_name, first_connected_at,
                         last_disconnected_at, unique_connected_seconds, session_count, map_count,
                         cursus_session_count, interaction_count, recalculated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0,now())
                     ON CONFLICT (attendance_date, user_uuid, timezone) DO UPDATE SET
                        username = EXCLUDED.username,
                        email = EXCLUDED.email,
                        display_name = EXCLUDED.display_name,
                        first_connected_at = EXCLUDED.first_connected_at,
                        last_disconnected_at = EXCLUDED.last_disconnected_at,
                        unique_connected_seconds = EXCLUDED.unique_connected_seconds,
                        session_count = EXCLUDED.session_count,
                        map_count = EXCLUDED.map_count,
                        cursus_session_count = EXCLUDED.cursus_session_count,
                        recalculated_at = now()`,
                    [
                        row.date,
                        timezone,
                        row.userUuid,
                        row.username ?? row.userUuid,
                        row.email,
                        row.displayName,
                        row.firstJoinAt,
                        row.lastLeaveAt,
                        row.totalDurationSeconds,
                        row.sessionsCount,
                        mapCount,
                        cursusSessionCount,
                    ]
                );
                await this.upsertDailyDimensionRows(userUuid, date, timezone, sessions, client);
                await this.enqueueGatewayAttendance([...gatewayRows, ...correctionRows], client);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally {
                client.release();
            }
        }
    }

    public async enqueueGatewayAttendance(records: GatewayAttendanceDailyRecord[], client?: PoolClient): Promise<void> {
        const queryable = client ?? this.pool;
        for (const record of records) {
            const integrationKey = [
                record.username.trim().toLowerCase(),
                record.cursusSessionId,
                record.attendanceDate,
                record.timezone,
            ].join(":");
            await queryable.query(
                `INSERT INTO vc_gateway_attendance_outbox
                    (integration_key, payload, status, attempts, next_attempt_at, locked_at,
                     delivered_at, last_error, created_at, updated_at)
                 VALUES ($1, $2::jsonb, 'pending', 0, now(), NULL, NULL, NULL, now(), now())
                 ON CONFLICT (integration_key) DO UPDATE SET
                    payload = EXCLUDED.payload,
                    status = 'pending',
                    attempts = 0,
                    next_attempt_at = now(),
                    locked_at = NULL,
                    delivered_at = NULL,
                    last_error = NULL,
                    updated_at = now()
                 WHERE (EXCLUDED.payload->>'source_updated_at')::timestamptz >=
                       (vc_gateway_attendance_outbox.payload->>'source_updated_at')::timestamptz`,
                [integrationKey, JSON.stringify(gatewayRecordToPayload(record))]
            );
        }
    }

    private async gatewayAttendanceCorrections(
        userUuid: string,
        date: string,
        timezone: string,
        current: GatewayAttendanceDailyRecord[],
        client: PoolClient
    ): Promise<GatewayAttendanceDailyRecord[]> {
        const previous = await client.query(
            `SELECT payload
               FROM vc_gateway_attendance_outbox
              WHERE payload->>'oauth_user_id' = $1
                AND payload->>'attendance_date' = $2
                AND payload->>'timezone' = $3`,
            [userUuid, date, timezone]
        );
        const currentKeys = new Set(
            current.map((record) =>
                [
                    record.username.trim().toLowerCase(),
                    record.cursusSessionId,
                    record.attendanceDate,
                    record.timezone,
                ].join(":")
            )
        );
        return previous.rows
            .map((row) => payloadToGatewayRecord(row.payload))
            .filter((record) => {
                const key = [
                    record.username.trim().toLowerCase(),
                    record.cursusSessionId,
                    record.attendanceDate,
                    record.timezone,
                ].join(":");
                return !currentKeys.has(key) && record.uniqueConnectedSeconds > 0;
            })
            .map((record) => ({
                ...record,
                campusMapIds: [],
                uniqueConnectedSeconds: 0,
                sessionCount: 0,
                firstConnectedAt: undefined,
                lastDisconnectedAt: undefined,
                sourceUpdatedAt: new Date(),
            }));
    }

    public async claimGatewayAttendance(limit: number, now: Date): Promise<GatewayAttendanceOutboxItem[]> {
        const result = await this.pool.query(
            `WITH candidates AS (
                SELECT id
                  FROM vc_gateway_attendance_outbox
                 WHERE (status = 'pending' AND next_attempt_at <= $1)
                    OR (status = 'processing' AND locked_at <= $1 - interval '5 minutes')
                 ORDER BY next_attempt_at ASC, id ASC
                 LIMIT $2
                 FOR UPDATE SKIP LOCKED
             )
             UPDATE vc_gateway_attendance_outbox outbox
                SET status = 'processing',
                    attempts = outbox.attempts + 1,
                    locked_at = $1,
                    updated_at = now()
               FROM candidates
              WHERE outbox.id = candidates.id
          RETURNING outbox.id, outbox.payload, outbox.attempts`,
            [now, limit]
        );
        return result.rows.map((row) => ({
            id: Number(row.id),
            record: payloadToGatewayRecord(row.payload),
            attempts: Number(row.attempts),
        }));
    }

    public async markGatewayAttendanceDelivered(
        items: GatewayAttendanceOutboxItem[],
        deliveredAt: Date
    ): Promise<void> {
        for (const item of items) {
            await this.pool.query(
                `UPDATE vc_gateway_attendance_outbox
                    SET status = 'delivered', delivered_at = $2, locked_at = NULL, last_error = NULL, updated_at = now()
                  WHERE id = $1
                    AND payload->>'source_updated_at' = $3`,
                [item.id, deliveredAt, item.record.sourceUpdatedAt.toISOString()]
            );
        }
    }

    public async markGatewayAttendanceFailed(
        items: GatewayAttendanceOutboxItem[],
        error: string,
        retryAt: Date
    ): Promise<void> {
        for (const item of items) {
            await this.pool.query(
                `UPDATE vc_gateway_attendance_outbox
                    SET status = CASE WHEN attempts >= 10 THEN 'dead_letter' ELSE 'pending' END,
                        next_attempt_at = $2, locked_at = NULL,
                        last_error = left($3, 2000), updated_at = now()
                  WHERE id = $1
                    AND payload->>'source_updated_at' = $4`,
                [item.id, retryAt, error, item.record.sourceUpdatedAt.toISOString()]
            );
        }
    }

    public async listUserAttendanceSummaries(
        filter: CampusAttendanceFilter
    ): Promise<{ items: UserAttendanceSummary[]; total: number }> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const sourceTable = hasDimensionFilter(filter)
            ? "vc_attendance_user_daily_dimensions"
            : `(SELECT attendance_date,
                       timezone,
                       user_uuid,
                       unique_connected_seconds,
                       session_count,
                       first_connected_at,
                       last_disconnected_at,
                       NULL::bigint AS campus_map_id,
                       NULL::text AS map_slug,
                       NULL::bigint AS cursus_id,
                       NULL::bigint AS cursus_session_id
                FROM vc_attendance_user_daily)`;
        const params = [
            filter.from?.toISOString().slice(0, 10),
            filter.to?.toISOString().slice(0, 10),
            filter.username,
            filter.search,
            filter.minimumHours ? Math.floor(filter.minimumHours * 3600) : undefined,
            !!filter.onlineOnly,
            timezone,
            filter.limit,
            filter.offset,
            filter.campusMapId,
            filter.mapSlug,
            filter.cursusId,
            filter.cursusSessionId,
            filter.userUuid,
        ];
        const result = await this.pool.query(
            `WITH filtered AS (
                SELECT d.attendance_date,
                       d.timezone,
                       d.user_uuid,
                       base.username,
                       base.email,
                       base.display_name,
                       d.unique_connected_seconds,
                       d.session_count,
                       d.first_connected_at,
                       d.last_disconnected_at
                FROM ${sourceTable} d
                JOIN vc_attendance_user_daily base
                  ON base.attendance_date = d.attendance_date
                 AND base.user_uuid = d.user_uuid
                 AND base.timezone = d.timezone
                WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                  AND ($2::date IS NULL OR d.attendance_date <= $2)
                  AND ($3::text IS NULL OR lower(base.username) = lower($3))
                  AND ($4::text IS NULL OR lower(d.user_uuid || ' ' || base.username || ' ' || COALESCE(base.email,'') || ' ' || COALESCE(base.display_name,'')) LIKE '%' || lower($4) || '%')
                  AND d.timezone = $7
                  AND ($10::bigint IS NULL OR d.campus_map_id = $10)
                  AND ($11::text IS NULL OR d.map_slug = $11)
                  AND ($12::bigint IS NULL OR d.cursus_id = $12)
                  AND ($13::bigint IS NULL OR d.cursus_session_id = $13)
                  AND ($14::text IS NULL OR d.user_uuid = $14)
            ),
            grouped AS (
                SELECT d.user_uuid,
                       max(d.username) AS username,
                       max(d.email) AS email,
                       max(d.display_name) AS display_name,
                       count(*)::int AS days_attended,
                       sum(d.unique_connected_seconds)::int AS total_connected_seconds,
                       round(avg(d.unique_connected_seconds))::int AS average_daily_seconds,
                       min(d.first_connected_at) AS first_attendance_at,
                       max(d.last_disconnected_at) AS last_attendance_at
                FROM filtered d
                GROUP BY d.user_uuid
                HAVING ($5::int IS NULL OR sum(d.unique_connected_seconds) >= $5)
            ),
            decorated AS (
                SELECT g.*,
                       EXISTS (SELECT 1 FROM vc_attendance_sessions s WHERE s.user_uuid = g.user_uuid AND s.ended_at IS NULL) AS currently_online,
                       count(*) OVER()::int AS total_count
                FROM grouped g
                WHERE ($6::boolean = false OR EXISTS (SELECT 1 FROM vc_attendance_sessions s WHERE s.user_uuid = g.user_uuid AND s.ended_at IS NULL))
            )
            SELECT * FROM decorated
            ORDER BY total_connected_seconds DESC, username ASC
            LIMIT $8 OFFSET $9`,
            params
        );
        const total = Number(result.rows[0]?.total_count ?? 0);
        return {
            total,
            items: result.rows.map((row) => ({
                userUuid: row.user_uuid,
                username: row.username,
                email: row.email,
                displayName: row.display_name,
                daysAttended: Number(row.days_attended ?? 0),
                totalConnectedSeconds: Number(row.total_connected_seconds ?? 0),
                averageDailySeconds: Number(row.average_daily_seconds ?? 0),
                firstAttendanceAt: row.first_attendance_at,
                lastAttendanceAt: row.last_attendance_at,
                currentlyOnline: row.currently_online,
            })),
        };
    }

    public async getUserAttendanceCalendar(input: {
        userUuid: string;
        month: string;
        timezone: string;
        campusMapId?: number;
        mapSlug?: string;
        cursusId?: number;
        cursusSessionId?: number;
    }): Promise<UserAttendanceCalendar> {
        const user = await this.getUser(input.userUuid);
        const from = `${input.month}-01`;
        const to = nextMonthDate(input.month);
        const hasFilters = hasDimensionFilter(input);
        const result = hasFilters
            ? await this.pool.query(
                  `SELECT d.attendance_date,
                          d.timezone,
                          d.user_uuid,
                          max(base.username) AS username,
                          max(base.email) AS email,
                          max(base.display_name) AS display_name,
                          sum(d.unique_connected_seconds)::int AS unique_connected_seconds,
                          sum(d.session_count)::int AS session_count,
                          min(d.first_connected_at) AS first_connected_at,
                          max(d.last_disconnected_at) AS last_disconnected_at
                   FROM vc_attendance_user_daily_dimensions d
                   JOIN vc_attendance_user_daily base
                     ON base.attendance_date = d.attendance_date
                    AND base.user_uuid = d.user_uuid
                    AND base.timezone = d.timezone
                   WHERE d.user_uuid = $1
                     AND d.timezone = $2
                     AND d.attendance_date >= $3::date
                     AND d.attendance_date < $4::date
                     AND ($5::bigint IS NULL OR d.campus_map_id = $5)
                     AND ($6::text IS NULL OR d.map_slug = $6)
                     AND ($7::bigint IS NULL OR d.cursus_id = $7)
                     AND ($8::bigint IS NULL OR d.cursus_session_id = $8)
                   GROUP BY d.attendance_date, d.timezone, d.user_uuid
                   ORDER BY d.attendance_date ASC`,
                  [
                      input.userUuid,
                      input.timezone,
                      from,
                      to,
                      input.campusMapId,
                      input.mapSlug,
                      input.cursusId,
                      input.cursusSessionId,
                  ]
              )
            : await this.pool.query(
                  `SELECT *
                   FROM vc_attendance_user_daily
                   WHERE user_uuid = $1
                     AND timezone = $2
                     AND attendance_date >= $3::date
                     AND attendance_date < $4::date
                   ORDER BY attendance_date ASC`,
                  [input.userUuid, input.timezone, from, to]
              );
        const dimensions = await this.pool.query(
            `SELECT *
             FROM vc_attendance_user_daily_dimensions
             WHERE user_uuid = $1
               AND timezone = $2
               AND attendance_date >= $3::date
               AND attendance_date < $4::date
               AND ($5::bigint IS NULL OR campus_map_id = $5)
               AND ($6::text IS NULL OR map_slug = $6)
               AND ($7::bigint IS NULL OR cursus_id = $7)
               AND ($8::bigint IS NULL OR cursus_session_id = $8)
             ORDER BY attendance_date ASC`,
            [
                input.userUuid,
                input.timezone,
                from,
                to,
                input.campusMapId,
                input.mapSlug,
                input.cursusId,
                input.cursusSessionId,
            ]
        );
        const mapsByDate = new Map<string, UserAttendanceCalendar["days"][number]["maps"]>();
        for (const row of dimensions.rows) {
            const date = row.attendance_date.toISOString().slice(0, 10);
            mapsByDate.set(date, [
                ...(mapsByDate.get(date) ?? []),
                {
                    campusMapId: row.campus_map_id,
                    mapSlug: row.map_slug,
                    mapName: row.map_name,
                    connectedSeconds: Number(row.unique_connected_seconds ?? 0),
                },
            ]);
        }
        const days = result.rows.map((row) => {
            const date = row.attendance_date.toISOString().slice(0, 10);
            return {
                date,
                connectedSeconds: Number(row.unique_connected_seconds ?? 0),
                hours: Math.round((Number(row.unique_connected_seconds ?? 0) / 3600) * 100) / 100,
                sessionCount: Number(row.session_count ?? 0),
                firstConnectedAt: row.first_connected_at,
                lastDisconnectedAt: row.last_disconnected_at,
                maps: mapsByDate.get(date) ?? [],
            };
        });
        const totalConnectedSeconds = days.reduce((sum, day) => sum + day.connectedSeconds, 0);
        const identity = user ?? {
            userUuid: input.userUuid,
            username: result.rows[0]?.username ?? input.userUuid,
            email: result.rows[0]?.email,
            displayName: result.rows[0]?.display_name,
        };
        return {
            user: {
                userUuid: input.userUuid,
                username: identity.username,
                email: identity.email,
                displayName: identity.displayName,
            },
            month: input.month,
            timezone: input.timezone,
            summary: {
                daysAttended: days.length,
                totalConnectedSeconds,
                averageDailySeconds: days.length ? Math.round(totalConnectedSeconds / days.length) : 0,
            },
            days,
        };
    }

    public async getUserAttendanceDay(input: {
        userUuid: string;
        date: string;
        timezone: string;
        campusMapId?: number;
        mapSlug?: string;
        cursusId?: number;
        cursusSessionId?: number;
    }): Promise<UserAttendanceDayDetail> {
        const start = localDateStartUtc(input.date, input.timezone);
        const end = localDateStartUtc(nextDate(input.date), input.timezone);
        const sessions = await this.listSessions({
            userUuid: input.userUuid,
            from: start,
            to: end,
            campusMapId: input.campusMapId,
            mapSlug: input.mapSlug,
            cursusId: input.cursusId,
            cursusSessionId: input.cursusSessionId,
            limit: 10000,
            offset: 0,
        });
        const parts = sessions.flatMap((session) => {
            const sessionStart = session.connectedAt ?? session.startedAt;
            const sessionEnd = session.endedAt ?? session.lastHeartbeatAt ?? new Date();
            return splitIntervalByLocalDate(sessionStart, sessionEnd, input.timezone)
                .filter((part) => part.date === input.date)
                .map((part) => ({ start: part.start, end: part.end }));
        });
        const intervals = mergeIntervals(parts).map((interval) => ({
            start: interval.start,
            end: interval.end,
            connectedSeconds: Math.floor((interval.end.getTime() - interval.start.getTime()) / 1000),
        }));
        const dimensions = await this.pool.query(
            `SELECT *
             FROM vc_attendance_user_daily_dimensions
             WHERE user_uuid = $1
               AND attendance_date = $2::date
               AND timezone = $3
               AND ($4::bigint IS NULL OR campus_map_id = $4)
               AND ($5::text IS NULL OR map_slug = $5)
               AND ($6::bigint IS NULL OR cursus_id = $6)
               AND ($7::bigint IS NULL OR cursus_session_id = $7)`,
            [
                input.userUuid,
                input.date,
                input.timezone,
                input.campusMapId,
                input.mapSlug,
                input.cursusId,
                input.cursusSessionId,
            ]
        );
        const interactions = await this.pool.query(
            `SELECT event_type, event_category, count(*)::int AS count,
                    count(DISTINCT target_user_uuid)::int AS unique_target_count,
                    array_agg(DISTINCT target_user_uuid) FILTER (WHERE target_user_uuid IS NOT NULL) AS target_user_uuids
             FROM vc_interaction_events
             WHERE actor_user_uuid = $1
               AND occurred_at >= $2
               AND occurred_at < $3
               AND (($4::bigint IS NULL AND $5::text IS NULL AND $6::bigint IS NULL AND $7::bigint IS NULL) OR EXISTS (
                   SELECT 1
                   FROM vc_attendance_sessions s
                   WHERE s.user_uuid = vc_interaction_events.actor_user_uuid
                     AND vc_interaction_events.occurred_at >= COALESCE(s.connected_at, s.started_at)
                     AND vc_interaction_events.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                     AND ($4::bigint IS NULL OR s.campus_map_id = $4)
                     AND ($5::text IS NULL OR s.map_slug = $5)
                     AND ($6::bigint IS NULL OR s.cursus_id = $6)
                     AND ($7::bigint IS NULL OR s.cursus_session_id = $7)
               ))
             GROUP BY event_type, event_category`,
            [input.userUuid, start, end, input.campusMapId, input.mapSlug, input.cursusId, input.cursusSessionId]
        );
        const identity = sessions[0];
        return {
            date: input.date,
            timezone: input.timezone,
            userUuid: input.userUuid,
            username: identity?.username ?? input.userUuid,
            connectedSeconds: intervals.reduce((sum, interval) => sum + interval.connectedSeconds, 0),
            intervals,
            sessions,
            maps: dimensions.rows.map((row) => ({
                campusMapId: row.campus_map_id,
                mapSlug: row.map_slug,
                mapName: row.map_name,
                connectedSeconds: Number(row.unique_connected_seconds ?? 0),
            })),
            cursusSessions: dimensions.rows.map((row) => ({
                cursusSessionId: row.cursus_session_id,
                cursusSessionName: row.cursus_session_name,
                connectedSeconds: Number(row.unique_connected_seconds ?? 0),
            })),
            interactionCount: interactions.rows.reduce((sum, row) => sum + Number(row.count), 0),
            interactionBreakdown: interactions.rows.map((row) => ({
                eventType: row.event_type as string,
                eventCategory: row.event_category as string,
                count: Number(row.count),
            })),
            uniquePeerCount: new Set(
                interactions.rows.flatMap((row) =>
                    Array.isArray(row.target_user_uuids) ? (row.target_user_uuids as string[]) : []
                )
            ).size,
            hasOpenSession: sessions.some((session) => !session.endedAt),
        };
    }

    public async getAttendanceDashboard(filter: CampusAttendanceFilter): Promise<AttendanceDashboard> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const from = filter.from?.toISOString().slice(0, 10);
        const to = filter.to?.toISOString().slice(0, 10);
        const sourceTable = hasDimensionFilter(filter)
            ? "vc_attendance_user_daily_dimensions"
            : `(SELECT attendance_date,
                       timezone,
                       user_uuid,
                       unique_connected_seconds,
                       session_count,
                       first_connected_at,
                       last_disconnected_at,
                       NULL::bigint AS campus_map_id,
                       NULL::text AS map_slug,
                       NULL::bigint AS cursus_id,
                       NULL::bigint AS cursus_session_id
                FROM vc_attendance_user_daily)`;
        const [
            totals,
            dailyTrend,
            dailyInteractions,
            peakConcurrency,
            activityTimeline,
            topUsers,
            maps,
            cursusSessions,
            interactions,
        ] = await Promise.all([
            this.pool.query(
                `WITH users AS (
                    SELECT d.user_uuid, sum(d.unique_connected_seconds)::int AS seconds
                    FROM ${sourceTable} d
                    JOIN vc_attendance_user_daily base
                      ON base.attendance_date = d.attendance_date
                     AND base.user_uuid = d.user_uuid
                     AND base.timezone = d.timezone
                    WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                      AND ($2::date IS NULL OR d.attendance_date <= $2)
                      AND ($3::text IS NULL OR d.user_uuid = $3)
                      AND ($4::text IS NULL OR lower(base.username) = lower($4))
                      AND d.timezone = $5
                      AND ($6::bigint IS NULL OR d.campus_map_id = $6)
                      AND ($7::text IS NULL OR d.map_slug = $7)
                      AND ($8::bigint IS NULL OR d.cursus_id = $8)
                      AND ($9::bigint IS NULL OR d.cursus_session_id = $9)
                    GROUP BY d.user_uuid
                )
                SELECT count(*)::int AS unique_attendees,
                       COALESCE(sum(seconds), 0)::int AS connected_seconds,
                       COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds), 0)::int AS median_seconds
                FROM users`,
                [
                    from,
                    to,
                    filter.userUuid,
                    filter.username,
                    timezone,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                ]
            ),
            this.pool.query(
                `SELECT d.attendance_date,
                        count(DISTINCT d.user_uuid)::int AS unique_attendees,
                        sum(d.unique_connected_seconds)::int AS connected_seconds,
                        sum(d.session_count)::int AS sessions
                 FROM ${sourceTable} d
                 JOIN vc_attendance_user_daily base
                   ON base.attendance_date = d.attendance_date
                  AND base.user_uuid = d.user_uuid
                  AND base.timezone = d.timezone
                 WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                   AND ($2::date IS NULL OR d.attendance_date <= $2)
                   AND ($3::text IS NULL OR d.user_uuid = $3)
                   AND ($4::text IS NULL OR lower(base.username) = lower($4))
                   AND d.timezone = $5
                   AND ($6::bigint IS NULL OR d.campus_map_id = $6)
                   AND ($7::text IS NULL OR d.map_slug = $7)
                   AND ($8::bigint IS NULL OR d.cursus_id = $8)
                   AND ($9::bigint IS NULL OR d.cursus_session_id = $9)
                 GROUP BY d.attendance_date
                 ORDER BY d.attendance_date ASC`,
                [
                    from,
                    to,
                    filter.userUuid,
                    filter.username,
                    timezone,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                ]
            ),
            this.pool.query(
                `SELECT (occurred_at AT TIME ZONE $3)::date AS activity_date,
                        count(*)::int AS interactions
                 FROM vc_interaction_events
                 WHERE ($1::date IS NULL OR (occurred_at AT TIME ZONE $3)::date >= $1)
                   AND ($2::date IS NULL OR (occurred_at AT TIME ZONE $3)::date <= $2)
                   AND ($4::text IS NULL OR actor_user_uuid = $4)
                   AND ($5::text IS NULL OR room_id = $5)
                   AND ($6::text IS NULL OR world = $6)
                   AND (($7::bigint IS NULL AND $8::text IS NULL AND $9::bigint IS NULL AND $10::bigint IS NULL) OR EXISTS (
                       SELECT 1
                       FROM vc_attendance_sessions s
                       WHERE s.user_uuid = vc_interaction_events.actor_user_uuid
                         AND vc_interaction_events.occurred_at >= COALESCE(s.connected_at, s.started_at)
                         AND vc_interaction_events.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                         AND ($7::bigint IS NULL OR s.campus_map_id = $7)
                         AND ($8::text IS NULL OR s.map_slug = $8)
                         AND ($9::bigint IS NULL OR s.cursus_id = $9)
                         AND ($10::bigint IS NULL OR s.cursus_session_id = $10)
                   ))
                 GROUP BY activity_date`,
                [
                    from,
                    to,
                    timezone,
                    filter.userUuid,
                    filter.roomId,
                    filter.world,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                ]
            ),
            this.pool.query(
                `WITH session_windows AS (
                    SELECT GREATEST(COALESCE(connected_at, started_at), COALESCE($1::timestamptz, '-infinity'::timestamptz)) AS started,
                           LEAST(
                               COALESCE(ended_at, last_heartbeat_at + make_interval(secs => $11::int), now()),
                               COALESCE($2::timestamptz, 'infinity'::timestamptz)
                           ) AS ended
                    FROM vc_attendance_sessions
                    WHERE join_status IN ('connected', 'closed', 'expired')
                      AND ($1::timestamptz IS NULL OR COALESCE(ended_at, last_heartbeat_at + make_interval(secs => $11::int), now()) >= $1)
                      AND ($2::timestamptz IS NULL OR COALESCE(connected_at, started_at) <= $2)
                      AND ($3::text IS NULL OR user_uuid = $3)
                      AND ($4::text IS NULL OR lower(username) = lower($4))
                      AND ($5::text IS NULL OR room_id = $5)
                      AND ($6::text IS NULL OR world = $6)
                      AND ($7::bigint IS NULL OR campus_map_id = $7)
                      AND ($8::text IS NULL OR map_slug = $8)
                      AND ($9::bigint IS NULL OR cursus_id = $9)
                      AND ($10::bigint IS NULL OR cursus_session_id = $10)
                ),
                events AS (
                    SELECT started AS ts, 1 AS delta FROM session_windows WHERE ended > started
                    UNION ALL
                    SELECT ended AS ts, -1 AS delta FROM session_windows WHERE ended > started
                ),
                running(concurrent_users) AS (
                    SELECT sum(delta) OVER (ORDER BY ts ASC, delta DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
                    FROM events
                )
                SELECT COALESCE(max(running.concurrent_users), 0)::int AS peak
                FROM running`,
                [
                    filter.from,
                    filter.to,
                    filter.userUuid,
                    filter.username,
                    filter.roomId,
                    filter.world,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                    ATTENDANCE_SESSION_STALE_AFTER_SECONDS,
                ]
            ),
            this.pool.query(
                `SELECT date_trunc('hour', occurred_at) AS occurred_at,
                        event_type,
                        count(*)::int AS count
                 FROM vc_interaction_events
                 WHERE ($1::timestamptz IS NULL OR occurred_at >= $1)
                   AND ($2::timestamptz IS NULL OR occurred_at <= $2)
                   AND ($3::text IS NULL OR actor_user_uuid = $3)
                   AND ($4::text IS NULL OR room_id = $4)
                   AND ($5::text IS NULL OR world = $5)
                   AND (($6::bigint IS NULL AND $7::text IS NULL AND $8::bigint IS NULL AND $9::bigint IS NULL) OR EXISTS (
                       SELECT 1
                       FROM vc_attendance_sessions s
                       WHERE s.user_uuid = vc_interaction_events.actor_user_uuid
                         AND vc_interaction_events.occurred_at >= COALESCE(s.connected_at, s.started_at)
                         AND vc_interaction_events.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                         AND ($6::bigint IS NULL OR s.campus_map_id = $6)
                         AND ($7::text IS NULL OR s.map_slug = $7)
                         AND ($8::bigint IS NULL OR s.cursus_id = $8)
                         AND ($9::bigint IS NULL OR s.cursus_session_id = $9)
                   ))
                 GROUP BY date_trunc('hour', occurred_at), event_type
                 ORDER BY occurred_at ASC, event_type ASC
                 LIMIT 500`,
                [
                    filter.from,
                    filter.to,
                    filter.userUuid,
                    filter.roomId,
                    filter.world,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                ]
            ),
            this.listUserAttendanceSummaries({ ...filter, timezone, limit: 10, offset: 0 }),
            this.getAttendanceByMap({ ...filter, timezone }),
            this.getAttendanceByCursusSession({ ...filter, timezone }),
            this.pool.query(
                `SELECT count(*)::int AS count
                 FROM vc_interaction_events
                 WHERE ($1::timestamptz IS NULL OR occurred_at >= $1)
                   AND ($2::timestamptz IS NULL OR occurred_at <= $2)
                   AND ($3::text IS NULL OR actor_user_uuid = $3)
                   AND ($4::text IS NULL OR room_id = $4)
                   AND ($5::text IS NULL OR world = $5)
                   AND (($6::bigint IS NULL AND $7::text IS NULL AND $8::bigint IS NULL AND $9::bigint IS NULL) OR EXISTS (
                       SELECT 1
                       FROM vc_attendance_sessions s
                       WHERE s.user_uuid = vc_interaction_events.actor_user_uuid
                         AND vc_interaction_events.occurred_at >= COALESCE(s.connected_at, s.started_at)
                         AND vc_interaction_events.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                         AND ($6::bigint IS NULL OR s.campus_map_id = $6)
                         AND ($7::text IS NULL OR s.map_slug = $7)
                         AND ($8::bigint IS NULL OR s.cursus_id = $8)
                         AND ($9::bigint IS NULL OR s.cursus_session_id = $9)
                   ))`,
                [
                    filter.from,
                    filter.to,
                    filter.userUuid,
                    filter.roomId,
                    filter.world,
                    filter.campusMapId,
                    filter.mapSlug,
                    filter.cursusId,
                    filter.cursusSessionId,
                ]
            ),
        ]);
        const connectedSeconds = Number(totals.rows[0]?.connected_seconds ?? 0);
        const uniqueAttendees = Number(totals.rows[0]?.unique_attendees ?? 0);
        const live = await this.listSessions({ ...filter, activeOnly: true, limit: 10000, offset: 0 });
        const dailyInteractionsByDate = new Map(
            dailyInteractions.rows.map((row) => [
                row.activity_date instanceof Date
                    ? row.activity_date.toISOString().slice(0, 10)
                    : String(row.activity_date),
                Number(row.interactions ?? 0),
            ])
        );
        return {
            uniqueAttendees,
            connectedHours: Math.round((connectedSeconds / 3600) * 100) / 100,
            activeUsersNow: new Set(live.map((session) => session.userUuid)).size,
            attendanceDays: dailyTrend.rows.length,
            averageHoursPerAttendee: uniqueAttendees
                ? Math.round((connectedSeconds / uniqueAttendees / 3600) * 100) / 100
                : 0,
            medianHoursPerAttendee: Math.round((Number(totals.rows[0]?.median_seconds ?? 0) / 3600) * 100) / 100,
            peakConcurrentUsers: Number(peakConcurrency.rows[0]?.peak ?? 0),
            totalSessions: dailyTrend.rows.reduce((sum, row) => sum + Number(row.sessions ?? 0), 0),
            totalInteractions: Number(interactions.rows[0]?.count ?? 0),
            dailyTrend: dailyTrend.rows.map((row) => ({
                date: row.attendance_date.toISOString().slice(0, 10),
                uniqueAttendees: Number(row.unique_attendees ?? 0),
                connectedSeconds: Number(row.connected_seconds ?? 0),
                sessions: Number(row.sessions ?? 0),
                interactions: dailyInteractionsByDate.get(row.attendance_date.toISOString().slice(0, 10)) ?? 0,
            })),
            maps,
            cursusSessions,
            topUsers: topUsers.items,
            activityTimeline: activityTimeline.rows.map((row) => ({
                occurredAt: row.occurred_at,
                eventType: row.event_type,
                count: Number(row.count ?? 0),
            })),
        };
    }

    public async getAttendanceByMap(filter: CampusAttendanceFilter): Promise<MapAttendanceSummary[]> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const result = await this.pool.query(
            `WITH attendance AS (
                SELECT d.campus_map_id, d.map_slug, d.map_name,
                    count(DISTINCT d.user_uuid)::int AS unique_attendees,
                    sum(d.unique_connected_seconds)::int AS connected_seconds,
                    sum(d.session_count)::int AS session_count,
                    min(d.first_connected_at) AS first_activity_at,
                    max(d.last_disconnected_at) AS last_activity_at
                FROM vc_attendance_user_daily_dimensions d
                JOIN vc_attendance_user_daily base
                  ON base.attendance_date = d.attendance_date
                 AND base.user_uuid = d.user_uuid
                 AND base.timezone = d.timezone
                WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                  AND ($2::date IS NULL OR d.attendance_date <= $2)
                  AND ($3::bigint IS NULL OR d.campus_map_id = $3)
                  AND ($4::bigint IS NULL OR d.cursus_id = $4)
                  AND ($5::bigint IS NULL OR d.cursus_session_id = $5)
                  AND d.timezone = $6
                  AND ($11::text IS NULL OR d.map_slug = $11)
                  AND ($12::text IS NULL OR d.user_uuid = $12)
                  AND ($13::text IS NULL OR lower(base.username) = lower($13))
                  AND ($14::text IS NULL OR lower(d.user_uuid || ' ' || base.username || ' ' || COALESCE(base.email,'') || ' ' || COALESCE(base.display_name,'')) LIKE '%' || lower($14) || '%')
                GROUP BY d.campus_map_id, d.map_slug, d.map_name
            ),
            interaction_counts AS (
                SELECT s.campus_map_id, s.map_slug, count(DISTINCT e.event_id)::int AS interaction_count
                FROM vc_interaction_events e
                JOIN vc_attendance_sessions s
                  ON s.user_uuid = e.actor_user_uuid
                 AND e.occurred_at >= COALESCE(s.connected_at, s.started_at)
                 AND e.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                WHERE s.campus_map_id IS NOT NULL
                  AND ($7::timestamptz IS NULL OR e.occurred_at >= $7)
                  AND ($8::timestamptz IS NULL OR e.occurred_at <= $8)
	                  AND ($3::bigint IS NULL OR s.campus_map_id = $3)
	                  AND ($4::bigint IS NULL OR s.cursus_id = $4)
	                  AND ($5::bigint IS NULL OR s.cursus_session_id = $5)
	                  AND ($9::text IS NULL OR e.room_id = $9)
	                  AND ($10::text IS NULL OR e.world = $10)
	                  AND ($11::text IS NULL OR s.map_slug = $11)
	                  AND ($12::text IS NULL OR e.actor_user_uuid = $12)
	                  AND ($13::text IS NULL OR lower(s.username) = lower($13))
                GROUP BY s.campus_map_id, s.map_slug
            )
            SELECT attendance.*,
                   COALESCE(interaction_counts.interaction_count, 0)::int AS interaction_count
            FROM attendance
            LEFT JOIN interaction_counts
              ON interaction_counts.campus_map_id IS NOT DISTINCT FROM attendance.campus_map_id
             AND interaction_counts.map_slug IS NOT DISTINCT FROM attendance.map_slug
            ORDER BY connected_seconds DESC NULLS LAST
            LIMIT 100`,
            [
                filter.from?.toISOString().slice(0, 10),
                filter.to?.toISOString().slice(0, 10),
                filter.campusMapId,
                filter.cursusId,
                filter.cursusSessionId,
                timezone,
                filter.from,
                filter.to,
                filter.roomId,
                filter.world,
                filter.mapSlug,
                filter.userUuid,
                filter.username,
                filter.search,
            ]
        );
        const live = await this.getLiveSessions();
        return result.rows.map((row) => {
            const connectedSeconds = Number(row.connected_seconds ?? 0);
            const uniqueAttendees = Number(row.unique_attendees ?? 0);
            return {
                campusMapId: row.campus_map_id,
                mapSlug: row.map_slug,
                mapName: row.map_name,
                uniqueAttendees,
                activeUsersNow: new Set(
                    live
                        .filter((session) => session.campusMapId === row.campus_map_id)
                        .map((session) => session.userUuid)
                ).size,
                connectedSeconds,
                connectedHours: Math.round((connectedSeconds / 3600) * 100) / 100,
                sessionCount: Number(row.session_count ?? 0),
                averageHoursPerAttendee: uniqueAttendees
                    ? Math.round((connectedSeconds / uniqueAttendees / 3600) * 100) / 100
                    : 0,
                interactionCount: Number(row.interaction_count ?? 0),
                firstActivityAt: row.first_activity_at,
                lastActivityAt: row.last_activity_at,
            };
        });
    }

    public async getAttendanceByCursusSession(
        filter: CampusAttendanceFilter
    ): Promise<CursusSessionAttendanceSummary[]> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const result = await this.pool.query(
            `WITH attendance AS (
                SELECT d.cursus_id, d.cursus_name, d.cursus_session_id, d.cursus_session_name,
                    max(d.campus_map_id) AS campus_map_id,
                    max(d.map_name) AS map_name,
                    count(DISTINCT d.user_uuid)::int AS unique_attendees,
                    sum(d.unique_connected_seconds)::int AS connected_seconds,
                    sum(d.session_count)::int AS session_count,
                    count(DISTINCT d.attendance_date)::int AS days
                FROM vc_attendance_user_daily_dimensions d
                JOIN vc_attendance_user_daily base
                  ON base.attendance_date = d.attendance_date
                 AND base.user_uuid = d.user_uuid
                 AND base.timezone = d.timezone
                WHERE ($1::date IS NULL OR d.attendance_date >= $1)
                  AND ($2::date IS NULL OR d.attendance_date <= $2)
                  AND ($3::bigint IS NULL OR d.campus_map_id = $3)
                  AND ($4::bigint IS NULL OR d.cursus_id = $4)
                  AND ($5::bigint IS NULL OR d.cursus_session_id = $5)
                  AND d.timezone = $6
                  AND ($11::text IS NULL OR d.map_slug = $11)
                  AND ($12::text IS NULL OR d.user_uuid = $12)
                  AND ($13::text IS NULL OR lower(base.username) = lower($13))
                  AND ($14::text IS NULL OR lower(d.user_uuid || ' ' || base.username || ' ' || COALESCE(base.email,'') || ' ' || COALESCE(base.display_name,'')) LIKE '%' || lower($14) || '%')
                GROUP BY d.cursus_id, d.cursus_name, d.cursus_session_id, d.cursus_session_name
            ),
            interaction_counts AS (
                SELECT s.cursus_id, s.cursus_session_id, count(DISTINCT e.event_id)::int AS interaction_count
                FROM vc_interaction_events e
                JOIN vc_attendance_sessions s
                  ON s.user_uuid = e.actor_user_uuid
                 AND e.occurred_at >= COALESCE(s.connected_at, s.started_at)
                 AND e.occurred_at <= COALESCE(s.ended_at, s.last_heartbeat_at + interval '180 seconds', now())
                WHERE s.cursus_session_id IS NOT NULL
                  AND ($7::timestamptz IS NULL OR e.occurred_at >= $7)
                  AND ($8::timestamptz IS NULL OR e.occurred_at <= $8)
	                  AND ($3::bigint IS NULL OR s.campus_map_id = $3)
	                  AND ($4::bigint IS NULL OR s.cursus_id = $4)
	                  AND ($5::bigint IS NULL OR s.cursus_session_id = $5)
	                  AND ($9::text IS NULL OR e.room_id = $9)
	                  AND ($10::text IS NULL OR e.world = $10)
	                  AND ($11::text IS NULL OR s.map_slug = $11)
	                  AND ($12::text IS NULL OR e.actor_user_uuid = $12)
	                  AND ($13::text IS NULL OR lower(s.username) = lower($13))
                GROUP BY s.cursus_id, s.cursus_session_id
            )
            SELECT attendance.*,
                   COALESCE(interaction_counts.interaction_count, 0)::int AS interaction_count
            FROM attendance
            LEFT JOIN interaction_counts
              ON interaction_counts.cursus_id IS NOT DISTINCT FROM attendance.cursus_id
             AND interaction_counts.cursus_session_id IS NOT DISTINCT FROM attendance.cursus_session_id
            ORDER BY connected_seconds DESC NULLS LAST
            LIMIT 100`,
            [
                filter.from?.toISOString().slice(0, 10),
                filter.to?.toISOString().slice(0, 10),
                filter.campusMapId,
                filter.cursusId,
                filter.cursusSessionId,
                timezone,
                filter.from,
                filter.to,
                filter.roomId,
                filter.world,
                filter.mapSlug,
                filter.userUuid,
                filter.username,
                filter.search,
            ]
        );
        const live = await this.getLiveSessions();
        return result.rows.map((row) => {
            const connectedSeconds = Number(row.connected_seconds ?? 0);
            return {
                cursusId: row.cursus_id,
                cursusName: row.cursus_name,
                cursusSessionId: row.cursus_session_id,
                cursusSessionName: row.cursus_session_name,
                campusMapId: row.campus_map_id,
                mapName: row.map_name,
                uniqueAttendees: Number(row.unique_attendees ?? 0),
                activeUsersNow: new Set(
                    live
                        .filter((session) => session.cursusSessionId === row.cursus_session_id)
                        .map((session) => session.userUuid)
                ).size,
                connectedSeconds,
                connectedHours: Math.round((connectedSeconds / 3600) * 100) / 100,
                averageDailyAttendance: Number(row.days ?? 0)
                    ? Math.round((Number(row.unique_attendees ?? 0) / Number(row.days ?? 1)) * 100) / 100
                    : 0,
                sessionCount: Number(row.session_count ?? 0),
                interactionCount: Number(row.interaction_count ?? 0),
            };
        });
    }

    public async finalizeStaleSessions(now: Date): Promise<number> {
        const result = await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET ended_at = last_heartbeat_at,
                 close_reason = 'stale_heartbeat',
                 duration_seconds = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (last_heartbeat_at - COALESCE(connected_at, started_at))))::int),
                 join_status = 'expired',
                 updated_at = now()
             WHERE ended_at IS NULL
               AND last_heartbeat_at IS NOT NULL
               AND last_heartbeat_at + make_interval(secs => $2::int) <= $1
             RETURNING user_uuid, COALESCE(connected_at, started_at) AS started, ended_at`,
            [now, ATTENDANCE_SESSION_STALE_AFTER_SECONDS]
        );
        const affected = new Map<string, Set<string>>();
        for (const row of result.rows) {
            const dates = affectedLocalDates(row.started, row.ended_at, VC_REPORT_TIMEZONE);
            const set = affected.get(row.user_uuid) ?? new Set<string>();
            dates.forEach((date) => set.add(date));
            affected.set(row.user_uuid, set);
        }
        for (const [userUuid, dates] of affected.entries()) {
            await this.recalculateUserDates(userUuid, Array.from(dates), VC_REPORT_TIMEZONE);
        }
        return result.rowCount ?? 0;
    }

    private async upsertDailyDimensionRows(
        userUuid: string,
        date: string,
        timezone: string,
        sessions: CampusAttendanceSession[],
        client: PoolClient
    ): Promise<void> {
        const dimensions = new Map<string, CampusAttendanceSession[]>();
        for (const session of sessions) {
            const key = [
                session.campusMapId ?? "",
                session.mapSlug ?? "",
                session.cursusId ?? "",
                session.cursusSessionId ?? "",
            ].join(":");
            dimensions.set(key, [...(dimensions.get(key) ?? []), session]);
        }

        for (const dimensionSessions of dimensions.values()) {
            const row = aggregateDailyAttendance(dimensionSessions, timezone).find((entry) => entry.date === date);
            if (!row) {
                continue;
            }
            const dimension = dimensionSessions[0];
            await client.query(
                `INSERT INTO vc_attendance_user_daily_dimensions
                    (attendance_date, timezone, user_uuid, campus_map_id, map_slug, map_name, cursus_id, cursus_name,
                     cursus_session_id, cursus_session_name, unique_connected_seconds, session_count,
                     first_connected_at, last_disconnected_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [
                    date,
                    timezone,
                    userUuid,
                    dimension.campusMapId,
                    dimension.mapSlug,
                    dimension.mapName,
                    dimension.cursusId,
                    dimension.cursusName,
                    dimension.cursusSessionId,
                    dimension.cursusSessionName,
                    row.totalDurationSeconds,
                    row.sessionsCount,
                    row.firstJoinAt,
                    row.lastLeaveAt,
                ]
            );
        }
    }

    public async assignTag(tag: CampusUserTag): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_user_tags (user_uuid, tag, source, assigned_by, assigned_at, is_active)
             VALUES ($1,$2,$3,$4,$5,true)
             ON CONFLICT (user_uuid, tag) WHERE is_active = true DO NOTHING`,
            [tag.userUuid, tag.tag, tag.source, tag.assignedBy, tag.assignedAt]
        );
    }

    public async revokeTag(userUuid: string, tag: string, revokedBy?: string): Promise<void> {
        await this.pool.query(
            "UPDATE vc_user_tags SET is_active = false, revoked_by = $3, revoked_at = now() WHERE user_uuid = $1 AND tag = $2 AND is_active = true",
            [userUuid, tag, revokedBy]
        );
    }

    public async getActiveTags(userUuid: string): Promise<string[]> {
        const result = await this.pool.query("SELECT tag FROM vc_user_tags WHERE user_uuid = $1 AND is_active = true", [
            userUuid,
        ]);
        return result.rows.map((row) => row.tag);
    }

    public async listTagDefinitions(): Promise<CampusTagDefinition[]> {
        const result = await this.pool.query(
            `SELECT d.*,
                    COUNT(DISTINCT t.user_uuid) FILTER (WHERE t.is_active = true) AS usage_count,
                    COUNT(DISTINCT t.user_uuid) FILTER (WHERE t.is_active = true) AS assigned_users_count,
                    COUNT(DISTINCT s.user_uuid) FILTER (WHERE s.ended_at IS NULL) AS online_users_count
             FROM vc_tag_definitions d
             LEFT JOIN vc_user_tags t ON t.tag = d.slug
             LEFT JOIN vc_attendance_sessions s ON s.user_uuid = t.user_uuid AND s.ended_at IS NULL AND t.is_active = true
             GROUP BY d.id
             ORDER BY d.sort_order ASC, d.label ASC`
        );
        return result.rows.map(rowToTagDefinition);
    }

    public async getTagDefinition(slug: string): Promise<CampusTagDefinition | undefined> {
        const result = await this.pool.query(
            `SELECT d.*,
                    COUNT(DISTINCT t.user_uuid) FILTER (WHERE t.is_active = true) AS usage_count,
                    COUNT(DISTINCT t.user_uuid) FILTER (WHERE t.is_active = true) AS assigned_users_count,
                    COUNT(DISTINCT s.user_uuid) FILTER (WHERE s.ended_at IS NULL) AS online_users_count
             FROM vc_tag_definitions d
             LEFT JOIN vc_user_tags t ON t.tag = d.slug
             LEFT JOIN vc_attendance_sessions s ON s.user_uuid = t.user_uuid AND s.ended_at IS NULL AND t.is_active = true
             WHERE d.slug = $1
             GROUP BY d.id`,
            [slug]
        );
        return result.rows[0] ? rowToTagDefinition(result.rows[0]) : undefined;
    }

    public async upsertTagDefinition(
        tag: Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">
    ): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_tag_definitions
                (slug, label, description, category, color, text_color, visual_badge_enabled, system, active, sort_order, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11, now()), COALESCE($12, now()))
             ON CONFLICT (slug) DO UPDATE SET
                label = EXCLUDED.label,
                description = EXCLUDED.description,
                category = EXCLUDED.category,
                color = EXCLUDED.color,
                text_color = EXCLUDED.text_color,
                visual_badge_enabled = EXCLUDED.visual_badge_enabled,
                system = EXCLUDED.system,
                active = EXCLUDED.active,
                sort_order = EXCLUDED.sort_order,
                updated_at = now()`,
            [
                tag.slug,
                tag.label,
                tag.description,
                tag.category,
                tag.color,
                tag.textColor,
                tag.visualBadgeEnabled,
                tag.system,
                tag.active,
                tag.sortOrder,
                tag.createdAt,
                tag.updatedAt,
            ]
        );
    }

    public async deleteTagDefinition(slug: string): Promise<void> {
        await this.pool.query("DELETE FROM vc_tag_definitions WHERE slug = $1", [slug]);
    }

    public async seedTagDefinitions(
        tags: Array<Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">>
    ): Promise<void> {
        await Promise.all(tags.map(async (tag) => this.upsertTagDefinition(tag)));
    }

    public async listUsers(filter: CampusUserFilter): Promise<CampusKnownUser[]> {
        const result = await this.pool.query(
            `SELECT u.* FROM vc_users u
             WHERE ($1::text IS NULL OR lower(u.user_uuid || ' ' || COALESCE(u.username,'') || ' ' || COALESCE(u.email,'') || ' ' || u.display_name) LIKE '%' || lower($1) || '%')
               AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM vc_user_tags t WHERE t.user_uuid = u.user_uuid AND t.tag = $2 AND t.is_active = true))
               AND ($3::boolean = false OR EXISTS (SELECT 1 FROM vc_user_tags t WHERE t.user_uuid = u.user_uuid AND t.tag = 'staff' AND t.is_active = true))
               AND ($4::boolean = false OR EXISTS (SELECT 1 FROM vc_attendance_sessions s WHERE s.user_uuid = u.user_uuid AND s.ended_at IS NULL))
             ORDER BY u.last_seen_at DESC
             LIMIT $5 OFFSET $6`,
            [filter.search, filter.tag, !!filter.staffOnly, !!filter.onlineOnly, filter.limit, filter.offset]
        );
        return Promise.all(
            result.rows.map(async (row) => {
                const user = rowToUser(row);
                return {
                    ...user,
                    tags: await this.getActiveTags(user.userUuid),
                };
            })
        );
    }

    public async getUser(userUuid: string): Promise<CampusKnownUser | undefined> {
        const result = await this.pool.query("SELECT * FROM vc_users WHERE user_uuid = $1", [userUuid]);
        return result.rows[0]
            ? {
                  ...rowToUser(result.rows[0]),
                  tags: await this.getActiveTags(userUuid),
              }
            : undefined;
    }

    public async addInteractionEvents(events: CampusInteractionEvent[]): Promise<void> {
        await Promise.all(
            events.map((event) =>
                this.pool.query(
                    `INSERT INTO vc_interaction_events
                    (event_id, event_type, event_category, actor_user_uuid, actor_username,
                     normalized_actor_username, actor_display_name, target_user_uuid, target_username,
                     normalized_target_username, target_display_name, room_id, room_name, world, space_name,
                     group_id, campus_map_id, map_slug, cursus_id, cursus_session_id, position_x, position_y,
                     metadata_json, occurred_at)
                 VALUES ($1,$2,$3,$4,$5,lower(trim($5)),$6,$7,$8,lower(trim($8)),$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
                 ON CONFLICT (event_id) DO NOTHING`,
                    [
                        event.eventId,
                        event.eventType,
                        event.eventCategory,
                        event.actorUserUuid,
                        event.actorUsername,
                        event.actorDisplayName,
                        event.targetUserUuid,
                        event.targetUsername,
                        event.targetDisplayName,
                        event.roomId,
                        event.roomName,
                        event.world,
                        event.spaceName,
                        event.groupId,
                        event.campusMapId,
                        event.mapSlug,
                        event.cursusId,
                        event.cursusSessionId,
                        event.position?.x,
                        event.position?.y,
                        event.metadata ?? {},
                        event.occurredAt,
                    ]
                )
            )
        );
    }

    public async listInteractionEvents(filter: CampusInteractionFilter): Promise<CampusInteractionEvent[]> {
        const result = await this.pool.query(
            `SELECT * FROM vc_interaction_events
             WHERE ($1::timestamptz IS NULL OR occurred_at >= $1)
               AND ($2::timestamptz IS NULL OR occurred_at <= $2)
               AND ($3::text IS NULL OR event_category = $3)
               AND ($4::text IS NULL OR event_type = $4)
               AND ($5::text IS NULL OR actor_user_uuid = $5)
               AND ($6::text IS NULL OR target_user_uuid = $6)
               AND ($7::text IS NULL OR room_id = $7)
               AND ($8::text IS NULL OR world = $8)
               AND ($9::text IS NULL OR normalized_actor_username = lower(trim($9)))
               AND ($10::text IS NULL OR normalized_target_username = lower(trim($10)))
               AND ($11::bigint IS NULL OR campus_map_id = $11)
               AND ($12::text IS NULL OR map_slug = $12)
               AND ($13::bigint IS NULL OR cursus_id = $13)
               AND ($14::bigint IS NULL OR cursus_session_id = $14)
             ORDER BY occurred_at DESC
             LIMIT $15 OFFSET $16`,
            [
                filter.from,
                filter.to,
                filter.eventCategory,
                filter.eventType,
                filter.actorUserUuid,
                filter.targetUserUuid,
                filter.roomId,
                filter.world,
                filter.actorUsername,
                filter.targetUsername,
                filter.campusMapId,
                filter.mapSlug,
                filter.cursusId,
                filter.cursusSessionId,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToInteraction);
    }

    public async listUserDailyInteractionReports(filter: CampusInteractionFilter) {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const result = await this.pool.query(
            `WITH filtered AS (
                SELECT e.*, (e.occurred_at AT TIME ZONE $1)::date AS local_date,
                       COALESCE(e.normalized_actor_username, lower(trim(e.actor_username)), lower(trim(u.username))) AS report_username,
                       COALESCE(e.actor_display_name, u.display_name) AS report_display_name
                FROM vc_interaction_events e
                LEFT JOIN vc_users u ON u.user_uuid = e.actor_user_uuid
                WHERE e.actor_user_uuid IS NOT NULL
                  AND COALESCE(e.normalized_actor_username, lower(trim(e.actor_username)), lower(trim(u.username))) IS NOT NULL
                  AND ($2::date IS NULL OR (e.occurred_at AT TIME ZONE $1)::date >= $2)
                  AND ($3::date IS NULL OR (e.occurred_at AT TIME ZONE $1)::date <= $3)
                  AND ($4::text IS NULL OR COALESCE(e.normalized_actor_username, lower(trim(e.actor_username)), lower(trim(u.username))) = lower(trim($4)))
                  AND ($5::text IS NULL OR e.event_category = $5)
                  AND ($6::text IS NULL OR e.event_type = $6)
                  AND ($7::bigint IS NULL OR e.campus_map_id = $7)
                  AND ($8::bigint IS NULL OR e.cursus_session_id = $8)
            ), typed AS (
                SELECT local_date, report_username, actor_user_uuid, max(report_display_name) AS display_name,
                       event_type, event_category, count(*)::int AS count,
                       count(DISTINCT target_user_uuid)::int AS unique_target_count
                FROM filtered
                GROUP BY local_date, report_username, actor_user_uuid, event_type, event_category
            ), type_rows AS (
                SELECT local_date, report_username, actor_user_uuid, max(display_name) AS display_name,
                       sum(count)::int AS total_interactions,
                       jsonb_agg(jsonb_build_object('eventType', event_type, 'eventCategory', event_category,
                           'count', count, 'uniqueTargetCount', unique_target_count) ORDER BY event_type) AS types
                FROM typed GROUP BY local_date, report_username, actor_user_uuid
            ), category_rows AS (
                SELECT local_date, report_username, actor_user_uuid,
                       jsonb_agg(jsonb_build_object('category', event_category, 'count', count) ORDER BY event_category) AS categories
                FROM (
                    SELECT local_date, report_username, actor_user_uuid, event_category, count(*)::int AS count
                    FROM filtered GROUP BY local_date, report_username, actor_user_uuid, event_category
                ) categories GROUP BY local_date, report_username, actor_user_uuid
            ), daily AS (
                SELECT local_date, report_username, actor_user_uuid,
                       count(DISTINCT target_user_uuid)::int AS unique_peer_count,
                       min(occurred_at) AS first_interaction_at, max(occurred_at) AS last_interaction_at,
                       max(cursus_session_id) AS cursus_session_id
                FROM filtered GROUP BY local_date, report_username, actor_user_uuid
            )
            SELECT t.*, c.categories, d.unique_peer_count, d.first_interaction_at, d.last_interaction_at,
                   d.cursus_session_id, count(*) OVER()::int AS total_rows
            FROM type_rows t
            JOIN category_rows c USING (local_date, report_username, actor_user_uuid)
            JOIN daily d USING (local_date, report_username, actor_user_uuid)
            ORDER BY local_date DESC, report_username
            LIMIT $9 OFFSET $10`,
            [
                timezone,
                filter.dateFrom,
                filter.dateTo,
                filter.actorUsername,
                filter.eventCategory,
                filter.eventType,
                filter.campusMapId,
                filter.cursusSessionId,
                filter.limit,
                filter.offset,
            ]
        );
        return {
            items: result.rows.map((row) => ({
                date: String(row.local_date).slice(0, 10),
                timezone,
                userUuid: row.actor_user_uuid as string,
                username: row.report_username as string,
                displayName: row.display_name as string | undefined,
                cursusSessionId: row.cursus_session_id as number | undefined,
                totalInteractions: Number(row.total_interactions),
                categories: row.categories as Array<{ category: string; count: number }>,
                types: row.types as Array<{
                    eventType: string;
                    eventCategory: string;
                    count: number;
                    uniqueTargetCount: number;
                }>,
                uniquePeerCount: Number(row.unique_peer_count),
                firstInteractionAt: row.first_interaction_at as Date,
                lastInteractionAt: row.last_interaction_at as Date,
            })),
            total: Number(result.rows[0]?.total_rows ?? 0),
        };
    }

    public async getUserDailyInteractionReport(input: {
        username: string;
        date: string;
        timezone: string;
        cursusSessionId?: number;
        campusMapId?: number;
    }) {
        const result = await this.listUserDailyInteractionReports({
            actorUsername: input.username,
            dateFrom: input.date,
            dateTo: input.date,
            timezone: input.timezone,
            cursusSessionId: input.cursusSessionId,
            campusMapId: input.campusMapId,
            limit: 1,
            offset: 0,
        });
        return result.items[0];
    }

    public async *streamUserDailyInteractionReports(filter: Omit<CampusInteractionFilter, "limit" | "offset">) {
        let offset = 0;
        while (true) {
            const page = await this.listUserDailyInteractionReports({ ...filter, limit: 500, offset });
            for (const row of page.items) yield row;
            if (page.items.length < 500) return;
            offset += page.items.length;
        }
    }

    public async addAuditLog(log: CampusAdminAuditLog): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_admin_audit_logs
                (admin_user_uuid, admin_email, action, target_type, target_id, before_json, after_json, ip_hash, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
                log.adminUserUuid,
                log.adminEmail,
                log.action,
                log.targetType,
                log.targetId,
                log.before,
                log.after,
                log.ipHash,
                log.createdAt,
            ]
        );
    }

    public async listAuditLogs(filter: { limit: number; offset: number }): Promise<CampusAdminAuditLog[]> {
        const result = await this.pool.query(
            "SELECT * FROM vc_admin_audit_logs ORDER BY created_at DESC LIMIT $1 OFFSET $2",
            [filter.limit, filter.offset]
        );
        return result.rows.map((row) => ({
            adminUserUuid: row.admin_user_uuid,
            adminEmail: row.admin_email,
            action: row.action,
            targetType: row.target_type,
            targetId: row.target_id,
            before: row.before_json,
            after: row.after_json,
            ipHash: row.ip_hash,
            createdAt: row.created_at,
        }));
    }

    public async getDashboardSummary(filter: {
        from?: Date;
        to?: Date;
        world?: string;
        roomId?: string;
    }): Promise<CampusDashboardSummary> {
        const memory = new InMemoryAnalyticsRepository();
        const sessions = await this.listSessions({ ...filter, limit: 10000, offset: 0 });
        await memory.seedTagDefinitions(await this.listTagDefinitions());
        await Promise.all(
            sessions.map(async (session) => {
                await memory.startSession(session);
                if (session.joinStatus === "connected") {
                    await memory.markSessionJoined(session.sessionId);
                }
                if (session.endedAt) {
                    await memory.closeSession(session.sessionId, session.closeReason ?? "closed", session.endedAt);
                }
            })
        );
        const activeAssignments = await this.pool.query(
            "SELECT user_uuid, tag, source, assigned_by, assigned_at, revoked_by, revoked_at, is_active FROM vc_user_tags WHERE is_active = true"
        );
        await Promise.all(
            activeAssignments.rows.map(async (row) =>
                memory.assignTag({
                    userUuid: row.user_uuid,
                    tag: row.tag,
                    source: row.source,
                    assignedBy: row.assigned_by,
                    assignedAt: row.assigned_at,
                    revokedBy: row.revoked_by,
                    revokedAt: row.revoked_at,
                    isActive: row.is_active,
                })
            )
        );
        await memory.addInteractionEvents(await this.listInteractionEvents({ ...filter, limit: 10000, offset: 0 }));
        return memory.getDashboardSummary(filter);
    }

    public async upsertHourlyAggregate(row: CampusHourlyActivityAggregate): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_analytics_hourly
                (bucket_start, timezone, campus_map_id, map_slug, cursus_id, cursus_session_id, tag_slug,
                 unique_users, peak_concurrent_users, connected_seconds, session_count, successful_join_count,
                 failed_join_count, expired_session_count, duplicate_session_count, interaction_count,
                 unique_interactors, staff_connected_seconds, updated_at)
             VALUES ($1,$2,COALESCE($3,-1),$4,$5,COALESCE($6,-1),COALESCE($7,''),$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now())
             ON CONFLICT (bucket_start, timezone, campus_map_id, cursus_session_id, tag_slug) DO UPDATE SET
                map_slug = EXCLUDED.map_slug,
                cursus_id = EXCLUDED.cursus_id,
                unique_users = EXCLUDED.unique_users,
                peak_concurrent_users = EXCLUDED.peak_concurrent_users,
                connected_seconds = EXCLUDED.connected_seconds,
                session_count = EXCLUDED.session_count,
                successful_join_count = EXCLUDED.successful_join_count,
                failed_join_count = EXCLUDED.failed_join_count,
                expired_session_count = EXCLUDED.expired_session_count,
                duplicate_session_count = EXCLUDED.duplicate_session_count,
                interaction_count = EXCLUDED.interaction_count,
                unique_interactors = EXCLUDED.unique_interactors,
                staff_connected_seconds = EXCLUDED.staff_connected_seconds,
                updated_at = now()`,
            [
                row.bucketStart,
                row.timezone,
                row.campusMapId,
                row.mapSlug,
                row.cursusId,
                row.cursusSessionId,
                row.tagSlug,
                row.uniqueUsers,
                row.peakConcurrentUsers,
                row.connectedSeconds,
                row.sessionCount,
                row.successfulJoinCount,
                row.failedJoinCount,
                row.expiredSessionCount,
                row.duplicateSessionCount,
                row.interactionCount,
                row.uniqueInteractors,
                row.staffConnectedSeconds,
            ]
        );
    }

    public async listHourlyActivity(filter: CampusAttendanceFilter): Promise<CampusHourlyActivityAggregate[]> {
        const result = await this.pool.query(
            `SELECT *
             FROM vc_analytics_hourly
             WHERE ($1::timestamptz IS NULL OR bucket_start >= $1)
               AND ($2::timestamptz IS NULL OR bucket_start <= $2)
               AND ($3::text IS NULL OR timezone = $3)
               AND ($4::bigint IS NULL OR campus_map_id = $4)
               AND ($5::text IS NULL OR map_slug = $5)
               AND ($6::bigint IS NULL OR cursus_id = $6)
               AND ($7::bigint IS NULL OR cursus_session_id = $7)
             ORDER BY bucket_start ASC
             LIMIT $8 OFFSET $9`,
            [
                filter.from,
                filter.to,
                filter.timezone,
                filter.campusMapId,
                filter.mapSlug,
                filter.cursusId,
                filter.cursusSessionId,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToHourlyAggregate);
    }

    public async upsertLearnerDailyEngagement(row: LearnerDailyEngagement): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_learner_engagement_daily
                (attendance_date, timezone, user_uuid, cursus_id, cursus_session_id, connected_seconds,
                 active_session_count, successful_join_count, failed_join_count, duplicate_session_count,
                 interaction_count, unique_peer_count, staff_interaction_count, map_count, first_connected_at,
                 last_disconnected_at, longest_session_seconds, attendance_target_met, calculated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,COALESCE($19, now()))
             ON CONFLICT (attendance_date, timezone, user_uuid) DO UPDATE SET
                cursus_id = EXCLUDED.cursus_id,
                cursus_session_id = EXCLUDED.cursus_session_id,
                connected_seconds = EXCLUDED.connected_seconds,
                active_session_count = EXCLUDED.active_session_count,
                successful_join_count = EXCLUDED.successful_join_count,
                failed_join_count = EXCLUDED.failed_join_count,
                duplicate_session_count = EXCLUDED.duplicate_session_count,
                interaction_count = EXCLUDED.interaction_count,
                unique_peer_count = EXCLUDED.unique_peer_count,
                staff_interaction_count = EXCLUDED.staff_interaction_count,
                map_count = EXCLUDED.map_count,
                first_connected_at = EXCLUDED.first_connected_at,
                last_disconnected_at = EXCLUDED.last_disconnected_at,
                longest_session_seconds = EXCLUDED.longest_session_seconds,
                attendance_target_met = EXCLUDED.attendance_target_met,
                calculated_at = EXCLUDED.calculated_at`,
            [
                row.attendanceDate,
                row.timezone,
                row.userUuid,
                row.cursusId,
                row.cursusSessionId,
                row.connectedSeconds,
                row.activeSessionCount,
                row.successfulJoinCount,
                row.failedJoinCount,
                row.duplicateSessionCount,
                row.interactionCount,
                row.uniquePeerCount,
                row.staffInteractionCount,
                row.mapCount,
                row.firstConnectedAt,
                row.lastDisconnectedAt,
                row.longestSessionSeconds,
                row.attendanceTargetMet,
                row.calculatedAt,
            ]
        );
    }

    public async listLearnerDailyEngagement(filter: CampusAttendanceFilter): Promise<LearnerDailyEngagement[]> {
        const result = await this.pool.query(
            `SELECT *
             FROM vc_learner_engagement_daily
             WHERE ($1::date IS NULL OR attendance_date >= $1)
               AND ($2::date IS NULL OR attendance_date <= $2)
               AND ($3::text IS NULL OR timezone = $3)
               AND ($4::text IS NULL OR user_uuid = $4)
               AND ($5::bigint IS NULL OR cursus_id = $5)
               AND ($6::bigint IS NULL OR cursus_session_id = $6)
             ORDER BY attendance_date DESC, user_uuid ASC
             LIMIT $7 OFFSET $8`,
            [
                filter.from?.toISOString().slice(0, 10),
                filter.to?.toISOString().slice(0, 10),
                filter.timezone,
                filter.userUuid,
                filter.cursusId,
                filter.cursusSessionId,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToLearnerDailyEngagement);
    }

    public async saveLearnerRiskSnapshot(snapshot: LearnerRiskSnapshot): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_learner_risk_snapshots
                (id, calculated_for_date, timezone, user_uuid, cursus_session_id, risk_score, risk_level,
                 risk_factors, metrics, model_version, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11, now()))
             ON CONFLICT (calculated_for_date, timezone, user_uuid, cursus_session_id, model_version) DO UPDATE SET
                risk_score = EXCLUDED.risk_score,
                risk_level = EXCLUDED.risk_level,
                risk_factors = EXCLUDED.risk_factors,
                metrics = EXCLUDED.metrics`,
            [
                snapshot.id,
                snapshot.calculatedForDate,
                snapshot.timezone,
                snapshot.userUuid,
                snapshot.cursusSessionId ?? -1,
                snapshot.riskScore,
                snapshot.riskLevel,
                snapshot.riskFactors,
                snapshot.metrics,
                snapshot.modelVersion,
                snapshot.createdAt,
            ]
        );
    }

    public async listLearnerRiskSnapshots(filter: {
        userUuid?: string;
        calculatedForDate?: string;
        cursusSessionId?: number;
        modelVersion?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerRiskSnapshot[]> {
        const result = await this.pool.query(
            `SELECT *
             FROM vc_learner_risk_snapshots
             WHERE ($1::text IS NULL OR user_uuid = $1)
               AND ($2::date IS NULL OR calculated_for_date = $2)
               AND ($3::bigint IS NULL OR cursus_session_id = $3)
               AND ($4::text IS NULL OR model_version = $4)
             ORDER BY calculated_for_date DESC, user_uuid ASC
             LIMIT $5 OFFSET $6`,
            [
                filter.userUuid,
                filter.calculatedForDate,
                filter.cursusSessionId,
                filter.modelVersion,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToLearnerRiskSnapshot);
    }

    public async getDashboardSetting(key: string): Promise<DashboardSetting | undefined> {
        const result = await this.pool.query("SELECT * FROM vc_dashboard_settings WHERE setting_key = $1", [key]);
        return result.rows[0] ? rowToDashboardSetting(result.rows[0]) : undefined;
    }

    public async upsertDashboardSetting(
        setting: Omit<DashboardSetting, "updatedAt"> & { updatedAt?: Date }
    ): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_dashboard_settings (setting_key, setting_value, updated_by, updated_at)
             VALUES ($1,$2,$3,COALESCE($4, now()))
             ON CONFLICT (setting_key) DO UPDATE SET
                setting_value = EXCLUDED.setting_value,
                updated_by = EXCLUDED.updated_by,
                updated_at = EXCLUDED.updated_at`,
            [setting.key, setting.value, setting.updatedBy, setting.updatedAt]
        );
    }

    public async createLearnerIntervention(intervention: LearnerIntervention): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_learner_interventions
                (id, user_uuid, cursus_session_id, risk_snapshot, intervention_type, status, priority, note,
                 assigned_admin_uuid, due_at, resolved_at, resolution_note, created_by, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [
                intervention.id,
                intervention.userUuid,
                intervention.cursusSessionId,
                intervention.riskSnapshot,
                intervention.interventionType,
                intervention.status,
                intervention.priority,
                intervention.note,
                intervention.assignedAdminUuid,
                intervention.dueAt,
                intervention.resolvedAt,
                intervention.resolutionNote,
                intervention.createdBy,
                intervention.createdAt,
                intervention.updatedAt,
            ]
        );
    }

    public async updateLearnerIntervention(
        id: string,
        patch: Partial<Omit<LearnerIntervention, "id" | "createdAt" | "createdBy">>
    ): Promise<LearnerIntervention | undefined> {
        const existing = await this.pool.query("SELECT * FROM vc_learner_interventions WHERE id = $1", [id]);
        if (!existing.rows[0]) {
            return undefined;
        }
        const current = rowToLearnerIntervention(existing.rows[0]);
        const updated = { ...current, ...patch, updatedAt: patch.updatedAt ?? new Date() };
        await this.pool.query(
            `UPDATE vc_learner_interventions
             SET cursus_session_id = $2,
                 risk_snapshot = $3,
                 intervention_type = $4,
                 status = $5,
                 priority = $6,
                 note = $7,
                 assigned_admin_uuid = $8,
                 due_at = $9,
                 resolved_at = $10,
                 resolution_note = $11,
                 updated_at = $12
             WHERE id = $1`,
            [
                id,
                updated.cursusSessionId,
                updated.riskSnapshot,
                updated.interventionType,
                updated.status,
                updated.priority,
                updated.note,
                updated.assignedAdminUuid,
                updated.dueAt,
                updated.resolvedAt,
                updated.resolutionNote,
                updated.updatedAt,
            ]
        );
        return updated;
    }

    public async listLearnerInterventions(filter: {
        userUuid?: string;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerIntervention[]> {
        const result = await this.pool.query(
            `SELECT *
             FROM vc_learner_interventions
             WHERE ($1::text IS NULL OR user_uuid = $1)
               AND ($2::bigint IS NULL OR cursus_session_id = $2)
               AND ($3::text IS NULL OR status = $3)
             ORDER BY updated_at DESC
             LIMIT $4 OFFSET $5`,
            [filter.userUuid, filter.cursusSessionId, filter.status, filter.limit, filter.offset]
        );
        return result.rows.map(rowToLearnerIntervention);
    }

    public async upsertAssignedLearners(entries: AssignedLearnerRosterEntry[]): Promise<void> {
        for (const entry of entries) {
            await this.pool.query(
                `INSERT INTO vc_assigned_learners
                    (user_uuid, username, email, display_name, cursus_id, cursus_session_id, source, status, assigned_at, synced_at)
                 VALUES ($1,$2,$3,$4,$5,COALESCE($6,-1),$7,$8,$9,COALESCE($10, now()))
                 ON CONFLICT (user_uuid, cursus_session_id) DO UPDATE SET
                    username = EXCLUDED.username,
                    email = EXCLUDED.email,
                    display_name = EXCLUDED.display_name,
                    cursus_id = EXCLUDED.cursus_id,
                    source = EXCLUDED.source,
                    status = EXCLUDED.status,
                    assigned_at = EXCLUDED.assigned_at,
                    synced_at = EXCLUDED.synced_at`,
                [
                    entry.userUuid,
                    entry.username,
                    entry.email,
                    entry.displayName,
                    entry.cursusId,
                    entry.cursusSessionId,
                    entry.source,
                    entry.status,
                    entry.assignedAt,
                    entry.syncedAt,
                ]
            );
        }
    }

    public async listAssignedLearners(filter: {
        cursusId?: number;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<AssignedLearnerRosterEntry[]> {
        const result = await this.pool.query(
            `SELECT *
             FROM vc_assigned_learners
             WHERE ($1::bigint IS NULL OR cursus_id = $1)
               AND ($2::bigint IS NULL OR cursus_session_id = $2)
               AND ($3::text IS NULL OR status = $3)
             ORDER BY COALESCE(display_name, username, user_uuid) ASC
             LIMIT $4 OFFSET $5`,
            [filter.cursusId, filter.cursusSessionId, filter.status, filter.limit, filter.offset]
        );
        return result.rows.map(rowToAssignedLearner);
    }

    public async countAssignedLearners(filter: {
        cursusId?: number;
        cursusSessionId?: number;
        status?: string;
    }): Promise<number> {
        const result = await this.pool.query(
            `SELECT count(*)::int AS count
             FROM vc_assigned_learners
             WHERE ($1::bigint IS NULL OR cursus_id = $1)
               AND ($2::bigint IS NULL OR cursus_session_id = $2)
               AND ($3::text IS NULL OR status = $3)`,
            [filter.cursusId, filter.cursusSessionId, filter.status]
        );
        return Number(result.rows[0]?.count ?? 0);
    }

    private async updateDailyRollup(row: Record<string, unknown>): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_attendance_daily
                (date, user_uuid, email, display_name, world, room_id, sessions_count, total_duration_seconds,
                 first_join_at, last_leave_at, active_minutes)
             VALUES (date($1), $2, $3, $4, $5, $6, 1, $7, $1, $8, CEIL($7::numeric / 60)::int)
             ON CONFLICT (date, user_uuid, world, room_id) DO UPDATE SET
                sessions_count = vc_attendance_daily.sessions_count + 1,
                total_duration_seconds = vc_attendance_daily.total_duration_seconds + EXCLUDED.total_duration_seconds,
                first_join_at = LEAST(vc_attendance_daily.first_join_at, EXCLUDED.first_join_at),
                last_leave_at = GREATEST(vc_attendance_daily.last_leave_at, EXCLUDED.last_leave_at),
                active_minutes = CEIL((vc_attendance_daily.total_duration_seconds + EXCLUDED.total_duration_seconds)::numeric / 60)::int,
                updated_at = now()`,
            [
                row.started_at,
                row.user_uuid,
                row.email,
                row.display_name,
                row.world,
                row.room_id,
                row.duration_seconds,
                row.ended_at,
            ]
        );
    }

    private async loadSessionsForAggregation(
        userUuid: string,
        start: Date,
        end: Date
    ): Promise<CampusAttendanceSession[]> {
        const result = await this.pool.query(
            `SELECT * FROM vc_attendance_sessions
             WHERE user_uuid = $1
               AND join_status IN ('connected', 'closed', 'expired')
               AND COALESCE(connected_at, started_at) < $3
               AND COALESCE(ended_at, last_heartbeat_at + make_interval(secs => $4::int), now()) > $2`,
            [userUuid, start, end, ATTENDANCE_SESSION_STALE_AFTER_SECONDS]
        );
        return result.rows.map(rowToSession);
    }

    private async backfillAttendanceV2IfNeeded(): Promise<void> {
        const state = await this.pool.query(
            `SELECT
                (SELECT count(*)::int FROM vc_attendance_sessions WHERE ended_at IS NOT NULL) AS raw_count,
                (SELECT count(*)::int FROM vc_attendance_user_daily) AS daily_count`
        );
        if (Number(state.rows[0]?.raw_count ?? 0) === 0 || Number(state.rows[0]?.daily_count ?? 0) > 0) {
            return;
        }

        const sessions = await this.pool.query(
            `SELECT user_uuid, COALESCE(connected_at, started_at) AS started, ended_at
             FROM vc_attendance_sessions
             WHERE ended_at IS NOT NULL
               AND join_status IN ('connected', 'closed', 'expired')`
        );
        const affected = new Map<string, Set<string>>();
        for (const row of sessions.rows) {
            const dates = affectedLocalDates(row.started, row.ended_at, VC_REPORT_TIMEZONE);
            const set = affected.get(row.user_uuid) ?? new Set<string>();
            dates.forEach((date) => set.add(date));
            affected.set(row.user_uuid, set);
        }
        for (const [userUuid, dates] of affected.entries()) {
            await this.recalculateUserDates(userUuid, Array.from(dates), VC_REPORT_TIMEZONE);
        }
    }

    private async backfillGatewayAttendanceOutboxIfNeeded(): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query("SELECT pg_advisory_lock(hashtext('vc_gateway_attendance_backfill_v1'))");
            const completed = await client.query(
                "SELECT 1 FROM vc_gateway_attendance_sync_state WHERE key = 'gateway-attendance-v1-backfill-complete'"
            );
            if (completed.rowCount) return;

            const sessions = await client.query(
                `SELECT user_uuid, COALESCE(connected_at, started_at) AS started, ended_at
                   FROM vc_attendance_sessions
                  WHERE ended_at IS NOT NULL
                    AND join_status IN ('connected', 'closed', 'expired')
                    AND cursus_id IS NOT NULL
                    AND cursus_session_id IS NOT NULL
                    AND username IS NOT NULL
                    AND trim(username) <> ''`
            );
            const affected = new Map<string, Set<string>>();
            for (const row of sessions.rows) {
                const dates = affectedLocalDates(row.started, row.ended_at, VC_REPORT_TIMEZONE);
                const userDates = affected.get(row.user_uuid) ?? new Set<string>();
                dates.forEach((date) => userDates.add(date));
                affected.set(row.user_uuid, userDates);
            }
            for (const [userUuid, dates] of affected.entries()) {
                await this.recalculateUserDates(userUuid, Array.from(dates), VC_REPORT_TIMEZONE);
            }
            await client.query(
                `INSERT INTO vc_gateway_attendance_sync_state (key, value, updated_at)
                 VALUES ('gateway-attendance-v1-backfill-complete', $1::jsonb, now())
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
                [
                    JSON.stringify({
                        completedAt: new Date().toISOString(),
                        users: affected.size,
                        sessions: sessions.rowCount,
                    }),
                ]
            );
        } finally {
            await client.query("SELECT pg_advisory_unlock(hashtext('vc_gateway_attendance_backfill_v1'))");
            client.release();
        }
    }
}

function gatewayRecordToPayload(record: GatewayAttendanceDailyRecord): Record<string, unknown> {
    return {
        username: record.username,
        oauth_user_id: record.oauthUserId,
        cursus_id: record.cursusId,
        cursus_session_id: record.cursusSessionId,
        campus_map_ids: record.campusMapIds,
        attendance_date: record.attendanceDate,
        timezone: record.timezone,
        unique_connected_seconds: record.uniqueConnectedSeconds,
        session_count: record.sessionCount,
        first_connected_at: record.firstConnectedAt?.toISOString() ?? null,
        last_disconnected_at: record.lastDisconnectedAt?.toISOString() ?? null,
        calculation_version: record.calculationVersion,
        source_updated_at: record.sourceUpdatedAt.toISOString(),
    };
}

function payloadToGatewayRecord(payload: Record<string, unknown>): GatewayAttendanceDailyRecord {
    return {
        username: String(payload.username),
        oauthUserId: String(payload.oauth_user_id),
        cursusId: Number(payload.cursus_id),
        cursusSessionId: Number(payload.cursus_session_id),
        campusMapIds: Array.isArray(payload.campus_map_ids) ? payload.campus_map_ids.map(Number) : [],
        attendanceDate: String(payload.attendance_date),
        timezone: String(payload.timezone),
        uniqueConnectedSeconds: Number(payload.unique_connected_seconds),
        sessionCount: Number(payload.session_count),
        firstConnectedAt:
            typeof payload.first_connected_at === "string" ? new Date(payload.first_connected_at) : undefined,
        lastDisconnectedAt:
            typeof payload.last_disconnected_at === "string" ? new Date(payload.last_disconnected_at) : undefined,
        calculationVersion: String(payload.calculation_version),
        sourceUpdatedAt: new Date(typeof payload.source_updated_at === "string" ? payload.source_updated_at : ""),
    };
}

function nextDate(date: string): string {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

function nextMonthDate(month: string): string {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
}

function rowToUser(row: RowRecord): CampusKnownUser {
    return {
        userUuid: row.user_uuid as string,
        username: (row.username as string | undefined) ?? (row.user_uuid as string),
        email: row.email as string | undefined,
        displayName: row.display_name as string,
        avatarName: row.avatar_name as string | undefined,
        cursusId: row.cursus_id as number | undefined,
        cursusSessionId: row.cursus_session_id as number | undefined,
        cursusName: row.cursus_name as string | undefined,
        cursusSessionName: row.cursus_session_name as string | undefined,
        firstSeenAt: row.first_seen_at as Date,
        lastSeenAt: row.last_seen_at as Date,
        lastRoomId: row.last_room_id as string | undefined,
        lastWorld: row.last_world as string | undefined,
        lastIpHash: row.last_ip_hash as string | undefined,
        lastUserAgentHash: row.last_user_agent_hash as string | undefined,
        source: (row.source as string | undefined) ?? "pusher",
    };
}

function rowToSession(row: RowRecord): CampusAttendanceSession {
    return {
        sessionId: row.session_id as string,
        userUuid: row.user_uuid as string,
        username: (row.username as string | undefined) ?? (row.user_uuid as string),
        email: row.email as string | undefined,
        displayName: row.display_name as string,
        roomId: row.room_id as string,
        roomName: (row.room_name as string | undefined) ?? (row.room_id as string),
        world: row.world as string,
        campusMapId: row.campus_map_id as number | undefined,
        mapSlug: row.map_slug as string | undefined,
        mapName: row.map_name as string | undefined,
        cursusId: row.cursus_id as number | undefined,
        cursusName: row.cursus_name as string | undefined,
        cursusSessionId: row.cursus_session_id as number | undefined,
        cursusSessionName: row.cursus_session_name as string | undefined,
        tabId: row.tab_id as string | undefined,
        startedAt: row.started_at as Date,
        connectedAt: row.connected_at as Date | undefined,
        endedAt: row.ended_at as Date | undefined,
        durationSeconds: row.duration_seconds as number | undefined,
        closeReason: row.close_reason as string | undefined,
        joinStatus: row.join_status as CampusAttendanceSession["joinStatus"],
        isDuplicateConnection: row.is_duplicate_connection as boolean,
        cameraInitialState: row.camera_initial_state as boolean,
        microphoneInitialState: row.microphone_initial_state as boolean,
        lastCameraState: (row.last_camera_state as boolean | undefined) ?? false,
        lastMicrophoneState: (row.last_microphone_state as boolean | undefined) ?? false,
        availabilityStatus: (row.availability_status as CampusAttendanceSession["availabilityStatus"] | undefined) ?? 0,
        ipHash: (row.ip_hash as string | undefined) ?? "",
        userAgentHash: (row.user_agent_hash as string | undefined) ?? "",
        tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
        staffBadgeEnabled: (row.staff_badge_enabled as boolean | undefined) ?? false,
        lastSeenAt:
            (row.last_seen_at as Date | undefined) ??
            (row.last_heartbeat_at as Date | undefined) ??
            (row.updated_at as Date),
        lastHeartbeatAt: row.last_heartbeat_at as Date | undefined,
        identitySource: row.identity_source as string | undefined,
        dimensionSource: row.dimension_source as string | undefined,
        position:
            row.position_x === null || row.position_y === null
                ? undefined
                : { x: row.position_x as number, y: row.position_y as number },
    };
}

function rowToInteraction(row: RowRecord): CampusInteractionEvent {
    return {
        eventId: row.event_id as string,
        eventType: row.event_type as string,
        eventCategory: row.event_category as string,
        actorUserUuid: row.actor_user_uuid as string | undefined,
        actorUsername: row.actor_username as string | undefined,
        actorDisplayName: row.actor_display_name as string | undefined,
        targetUserUuid: row.target_user_uuid as string | undefined,
        targetUsername: row.target_username as string | undefined,
        targetDisplayName: row.target_display_name as string | undefined,
        roomId: row.room_id as string | undefined,
        roomName: row.room_name as string | undefined,
        world: row.world as string | undefined,
        spaceName: row.space_name as string | undefined,
        groupId: row.group_id as string | undefined,
        campusMapId: row.campus_map_id as number | undefined,
        mapSlug: row.map_slug as string | undefined,
        cursusId: row.cursus_id as number | undefined,
        cursusSessionId: row.cursus_session_id as number | undefined,
        position:
            row.position_x === null || row.position_y === null
                ? undefined
                : { x: row.position_x as number, y: row.position_y as number },
        metadata: row.metadata_json as Record<string, unknown> | undefined,
        occurredAt: row.occurred_at as Date,
    };
}

function rowToHourlyAggregate(row: RowRecord): CampusHourlyActivityAggregate {
    return {
        bucketStart: row.bucket_start as Date,
        timezone: row.timezone as string,
        campusMapId: normalizeSentinelId(row.campus_map_id),
        mapSlug: row.map_slug as string | undefined,
        cursusId: row.cursus_id as number | undefined,
        cursusSessionId: normalizeSentinelId(row.cursus_session_id),
        tagSlug: row.tag_slug ? (row.tag_slug as string) : undefined,
        uniqueUsers: Number(row.unique_users ?? 0),
        peakConcurrentUsers: Number(row.peak_concurrent_users ?? 0),
        connectedSeconds: Number(row.connected_seconds ?? 0),
        sessionCount: Number(row.session_count ?? 0),
        successfulJoinCount: Number(row.successful_join_count ?? 0),
        failedJoinCount: Number(row.failed_join_count ?? 0),
        expiredSessionCount: Number(row.expired_session_count ?? 0),
        duplicateSessionCount: Number(row.duplicate_session_count ?? 0),
        interactionCount: Number(row.interaction_count ?? 0),
        uniqueInteractors: Number(row.unique_interactors ?? 0),
        staffConnectedSeconds: Number(row.staff_connected_seconds ?? 0),
    };
}

function rowToLearnerDailyEngagement(row: RowRecord): LearnerDailyEngagement {
    return {
        attendanceDate:
            row.attendance_date instanceof Date
                ? row.attendance_date.toISOString().slice(0, 10)
                : (row.attendance_date as string),
        timezone: row.timezone as string,
        userUuid: row.user_uuid as string,
        cursusId: row.cursus_id as number | undefined,
        cursusSessionId: row.cursus_session_id as number | undefined,
        connectedSeconds: Number(row.connected_seconds ?? 0),
        activeSessionCount: Number(row.active_session_count ?? 0),
        successfulJoinCount: Number(row.successful_join_count ?? 0),
        failedJoinCount: Number(row.failed_join_count ?? 0),
        duplicateSessionCount: Number(row.duplicate_session_count ?? 0),
        interactionCount: Number(row.interaction_count ?? 0),
        uniquePeerCount: Number(row.unique_peer_count ?? 0),
        staffInteractionCount: Number(row.staff_interaction_count ?? 0),
        mapCount: Number(row.map_count ?? 0),
        firstConnectedAt: row.first_connected_at as Date | undefined,
        lastDisconnectedAt: row.last_disconnected_at as Date | undefined,
        longestSessionSeconds: Number(row.longest_session_seconds ?? 0),
        attendanceTargetMet: row.attendance_target_met as boolean,
        calculatedAt: row.calculated_at as Date | undefined,
    };
}

function rowToLearnerRiskSnapshot(row: RowRecord): LearnerRiskSnapshot {
    return {
        id: row.id as string,
        calculatedForDate:
            row.calculated_for_date instanceof Date
                ? row.calculated_for_date.toISOString().slice(0, 10)
                : (row.calculated_for_date as string),
        timezone: row.timezone as string,
        userUuid: row.user_uuid as string,
        cursusSessionId: normalizeSentinelId(row.cursus_session_id),
        riskScore: Number(row.risk_score ?? 0),
        riskLevel: row.risk_level as LearnerRiskSnapshot["riskLevel"],
        riskFactors: row.risk_factors as Record<string, unknown>,
        metrics: row.metrics as Record<string, unknown>,
        modelVersion: row.model_version as string,
        createdAt: row.created_at as Date | undefined,
    };
}

function normalizeSentinelId(value: unknown): number | undefined {
    const normalized = Number(value);
    return Number.isFinite(normalized) && normalized >= 0 ? normalized : undefined;
}

function rowToDashboardSetting(row: RowRecord): DashboardSetting {
    return {
        key: row.setting_key as string,
        value: row.setting_value as Record<string, unknown>,
        updatedBy: row.updated_by as string | undefined,
        updatedAt: row.updated_at as Date,
    };
}

function rowToLearnerIntervention(row: RowRecord): LearnerIntervention {
    return {
        id: row.id as string,
        userUuid: row.user_uuid as string,
        cursusSessionId: row.cursus_session_id as number | undefined,
        riskSnapshot: row.risk_snapshot as Record<string, unknown>,
        interventionType: row.intervention_type as string,
        status: row.status as string,
        priority: row.priority as string,
        note: row.note as string,
        assignedAdminUuid: row.assigned_admin_uuid as string | undefined,
        dueAt: row.due_at as Date | undefined,
        resolvedAt: row.resolved_at as Date | undefined,
        resolutionNote: row.resolution_note as string | undefined,
        createdBy: row.created_by as string,
        createdAt: row.created_at as Date,
        updatedAt: row.updated_at as Date,
    };
}

function rowToAssignedLearner(row: RowRecord): AssignedLearnerRosterEntry {
    return {
        userUuid: row.user_uuid as string,
        username: row.username as string | undefined,
        email: row.email as string | undefined,
        displayName: row.display_name as string | undefined,
        cursusId: row.cursus_id as number | undefined,
        cursusSessionId: normalizeSentinelId(row.cursus_session_id),
        source: row.source as AssignedLearnerRosterEntry["source"],
        status: row.status as AssignedLearnerRosterEntry["status"],
        assignedAt: row.assigned_at as Date | undefined,
        syncedAt: row.synced_at as Date | undefined,
    };
}

function rowToTagDefinition(row: RowRecord): CampusTagDefinition {
    return {
        slug: row.slug as string,
        label: row.label as string,
        description: row.description as string | undefined,
        category: row.category as string,
        color: row.color as string,
        textColor: row.text_color as string,
        visualBadgeEnabled: row.visual_badge_enabled as boolean,
        system: row.system as boolean,
        active: row.active as boolean,
        sortOrder: row.sort_order as number,
        usageCount: Number(row.usage_count ?? 0),
        assignedUsersCount: Number(row.assigned_users_count ?? 0),
        onlineUsersCount: Number(row.online_users_count ?? 0),
        createdAt: row.created_at as Date | undefined,
        updatedAt: row.updated_at as Date | undefined,
    };
}

function hasDimensionFilter(
    filter: Pick<CampusAttendanceFilter, "campusMapId" | "mapSlug" | "cursusId" | "cursusSessionId">
): boolean {
    return (
        filter.campusMapId !== undefined ||
        filter.mapSlug !== undefined ||
        filter.cursusId !== undefined ||
        filter.cursusSessionId !== undefined
    );
}
