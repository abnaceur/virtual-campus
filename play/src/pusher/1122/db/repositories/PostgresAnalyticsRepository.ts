import fs from "fs";
import path from "path";
import type { Pool } from "pg";
import pg from "pg";
import type {
    CampusAdminAuditLog,
    CampusAttendanceSession,
    CampusDailyAttendance,
    CampusDashboardSummary,
    CampusInteractionEvent,
    CampusKnownUser,
    CampusUserTag,
} from "../../analytics/AnalyticsTypes";
import type {
    AnalyticsRepository,
    CampusAttendanceFilter,
    CampusInteractionFilter,
    CampusUserFilter,
} from "../../analytics/AnalyticsRepository";
import { InMemoryAnalyticsRepository } from "./InMemoryAnalyticsRepository";

const { Pool: PgPool } = pg;

type RowRecord = Record<string, unknown>;

export class PostgresAnalyticsRepository implements AnalyticsRepository {
    private readonly pool: Pool;

    public constructor(connectionString: string) {
        this.pool = new PgPool({ connectionString });
    }

    public async initialise(): Promise<void> {
        const migration = fs.readFileSync(
            path.join(__dirname, "../migrations/001_create_virtual_campus_analytics.sql"),
            "utf8"
        );
        await this.pool.query(migration);
    }

    public async upsertUser(user: CampusKnownUser): Promise<void> {
        await this.pool.query(
            `INSERT INTO vc_users
                (user_uuid, email, display_name, avatar_name, first_seen_at, last_seen_at, last_room_id, last_world,
                 last_ip_hash, last_user_agent_hash, source)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             ON CONFLICT (user_uuid) DO UPDATE SET
                email = EXCLUDED.email,
                display_name = EXCLUDED.display_name,
                avatar_name = EXCLUDED.avatar_name,
                last_seen_at = EXCLUDED.last_seen_at,
                last_room_id = EXCLUDED.last_room_id,
                last_world = EXCLUDED.last_world,
                last_ip_hash = EXCLUDED.last_ip_hash,
                last_user_agent_hash = EXCLUDED.last_user_agent_hash,
                updated_at = now()`,
            [
                user.userUuid,
                user.email,
                user.displayName,
                user.avatarName,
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
                (session_id, user_uuid, email, display_name, room_id, room_name, world, tab_id, started_at,
                 join_status, is_duplicate_connection, camera_initial_state, microphone_initial_state,
                 last_camera_state, last_microphone_state, ip_hash, user_agent_hash)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
             ON CONFLICT (session_id) DO NOTHING`,
            [
                session.sessionId,
                session.userUuid,
                session.email,
                session.displayName,
                session.roomId,
                session.roomName,
                session.world,
                session.tabId,
                session.startedAt,
                session.joinStatus,
                session.isDuplicateConnection,
                session.cameraInitialState,
                session.microphoneInitialState,
                session.lastCameraState,
                session.lastMicrophoneState,
                session.ipHash,
                session.userAgentHash,
            ]
        );
    }

    public async markSessionJoined(sessionId: string): Promise<void> {
        await this.pool.query(
            "UPDATE vc_attendance_sessions SET join_status = 'connected', updated_at = now() WHERE session_id = $1 AND ended_at IS NULL",
            [sessionId]
        );
    }

    public async heartbeatSession(sessionId: string, patch: Partial<CampusAttendanceSession>): Promise<void> {
        await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET last_camera_state = COALESCE($2, last_camera_state),
                 last_microphone_state = COALESCE($3, last_microphone_state),
                 updated_at = now()
             WHERE session_id = $1 AND ended_at IS NULL`,
            [sessionId, patch.lastCameraState, patch.lastMicrophoneState]
        );
    }

    public async closeSession(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const result = await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET ended_at = $2,
                 close_reason = $3,
                 duration_seconds = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($2 - started_at)))::int),
                 join_status = 'closed',
                 updated_at = now()
             WHERE session_id = $1 AND ended_at IS NULL
             RETURNING *`,
            [sessionId, endedAt, reason]
        );
        const row = result.rows[0];
        if (row) {
            await this.updateDailyRollup(row);
        }
    }

    public async markSessionFailed(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        await this.pool.query(
            `UPDATE vc_attendance_sessions
             SET ended_at = $2,
                 close_reason = $3,
                 duration_seconds = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ($2 - started_at)))::int),
                 join_status = 'failed',
                 updated_at = now()
             WHERE session_id = $1 AND ended_at IS NULL`,
            [sessionId, endedAt, reason]
        );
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
               AND ($6::boolean = false OR ended_at IS NULL)
             ORDER BY started_at DESC
             LIMIT $7 OFFSET $8`,
            [
                filter.from,
                filter.to,
                filter.userUuid,
                filter.roomId,
                filter.world,
                !!filter.activeOnly,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToSession);
    }

    public async listDailyAttendance(filter: CampusAttendanceFilter): Promise<CampusDailyAttendance[]> {
        const result = await this.pool.query(
            `SELECT * FROM vc_attendance_daily
             WHERE ($1::date IS NULL OR date >= $1)
               AND ($2::date IS NULL OR date <= $2)
               AND ($3::text IS NULL OR user_uuid = $3)
               AND ($4::text IS NULL OR room_id = $4)
               AND ($5::text IS NULL OR world = $5)
             ORDER BY date DESC, display_name ASC
             LIMIT $6 OFFSET $7`,
            [
                filter.from?.toISOString().slice(0, 10),
                filter.to?.toISOString().slice(0, 10),
                filter.userUuid,
                filter.roomId,
                filter.world,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map((row) => ({
            date: row.date.toISOString().slice(0, 10),
            userUuid: row.user_uuid,
            email: row.email,
            displayName: row.display_name,
            world: row.world,
            roomId: row.room_id,
            sessionsCount: row.sessions_count,
            totalDurationSeconds: row.total_duration_seconds,
            firstJoinAt: row.first_join_at,
            lastLeaveAt: row.last_leave_at,
            activeMinutes: row.active_minutes,
        }));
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

    public async listUsers(filter: CampusUserFilter): Promise<CampusKnownUser[]> {
        const result = await this.pool.query(
            `SELECT u.* FROM vc_users u
             WHERE ($1::text IS NULL OR lower(u.user_uuid || ' ' || COALESCE(u.email,'') || ' ' || u.display_name) LIKE '%' || lower($1) || '%')
               AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM vc_user_tags t WHERE t.user_uuid = u.user_uuid AND t.tag = $2 AND t.is_active = true))
               AND ($3::boolean = false OR EXISTS (SELECT 1 FROM vc_user_tags t WHERE t.user_uuid = u.user_uuid AND t.tag = 'staff' AND t.is_active = true))
               AND ($4::boolean = false OR EXISTS (SELECT 1 FROM vc_attendance_sessions s WHERE s.user_uuid = u.user_uuid AND s.ended_at IS NULL))
             ORDER BY u.last_seen_at DESC
             LIMIT $5 OFFSET $6`,
            [filter.search, filter.tag, !!filter.staffOnly, !!filter.onlineOnly, filter.limit, filter.offset]
        );
        return result.rows.map(rowToUser);
    }

    public async getUser(userUuid: string): Promise<CampusKnownUser | undefined> {
        const result = await this.pool.query("SELECT * FROM vc_users WHERE user_uuid = $1", [userUuid]);
        return result.rows[0] ? rowToUser(result.rows[0]) : undefined;
    }

    public async addInteractionEvents(events: CampusInteractionEvent[]): Promise<void> {
        await Promise.all(
            events.map((event) =>
                this.pool.query(
                    `INSERT INTO vc_interaction_events
                    (event_id, event_type, event_category, actor_user_uuid, actor_display_name, target_user_uuid,
                     target_display_name, room_id, room_name, world, space_name, group_id, position_x, position_y,
                     metadata_json, occurred_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
                 ON CONFLICT (event_id) DO NOTHING`,
                    [
                        event.eventId,
                        event.eventType,
                        event.eventCategory,
                        event.actorUserUuid,
                        event.actorDisplayName,
                        event.targetUserUuid,
                        event.targetDisplayName,
                        event.roomId,
                        event.roomName,
                        event.world,
                        event.spaceName,
                        event.groupId,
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
             ORDER BY occurred_at DESC
             LIMIT $9 OFFSET $10`,
            [
                filter.from,
                filter.to,
                filter.eventCategory,
                filter.eventType,
                filter.actorUserUuid,
                filter.targetUserUuid,
                filter.roomId,
                filter.world,
                filter.limit,
                filter.offset,
            ]
        );
        return result.rows.map(rowToInteraction);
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
        await memory.addInteractionEvents(await this.listInteractionEvents({ ...filter, limit: 10000, offset: 0 }));
        return memory.getDashboardSummary(filter);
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
}

function rowToUser(row: RowRecord): CampusKnownUser {
    return {
        userUuid: row.user_uuid as string,
        email: row.email as string | undefined,
        displayName: row.display_name as string,
        avatarName: row.avatar_name as string | undefined,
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
        email: row.email as string | undefined,
        displayName: row.display_name as string,
        roomId: row.room_id as string,
        roomName: (row.room_name as string | undefined) ?? (row.room_id as string),
        world: row.world as string,
        tabId: row.tab_id as string | undefined,
        startedAt: row.started_at as Date,
        endedAt: row.ended_at as Date | undefined,
        durationSeconds: row.duration_seconds as number | undefined,
        closeReason: row.close_reason as string | undefined,
        joinStatus: row.join_status as CampusAttendanceSession["joinStatus"],
        isDuplicateConnection: row.is_duplicate_connection as boolean,
        cameraInitialState: row.camera_initial_state as boolean,
        microphoneInitialState: row.microphone_initial_state as boolean,
        lastCameraState: (row.last_camera_state as boolean | undefined) ?? false,
        lastMicrophoneState: (row.last_microphone_state as boolean | undefined) ?? false,
        availabilityStatus: 0,
        ipHash: (row.ip_hash as string | undefined) ?? "",
        userAgentHash: (row.user_agent_hash as string | undefined) ?? "",
        tags: [],
        staffBadgeEnabled: false,
        lastSeenAt: row.updated_at as Date,
    };
}

function rowToInteraction(row: RowRecord): CampusInteractionEvent {
    return {
        eventId: row.event_id as string,
        eventType: row.event_type as string,
        eventCategory: row.event_category as string,
        actorUserUuid: row.actor_user_uuid as string | undefined,
        actorDisplayName: row.actor_display_name as string | undefined,
        targetUserUuid: row.target_user_uuid as string | undefined,
        targetDisplayName: row.target_display_name as string | undefined,
        roomId: row.room_id as string | undefined,
        roomName: row.room_name as string | undefined,
        world: row.world as string | undefined,
        spaceName: row.space_name as string | undefined,
        groupId: row.group_id as string | undefined,
        position:
            row.position_x === null || row.position_y === null
                ? undefined
                : { x: row.position_x as number, y: row.position_y as number },
        metadata: row.metadata_json as Record<string, unknown> | undefined,
        occurredAt: row.occurred_at as Date,
    };
}
