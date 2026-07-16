import fs from "fs";
import path from "path";
import pg from "pg";
import { AvailabilityStatus } from "@workadventure/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CampusAttendanceSession } from "../../src/pusher/1122/analytics/AnalyticsTypes";

const { Client } = pg;
const databaseUrl = process.env.VC_ANALYTICS_TEST_DB_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

function setPostgresTestEnv(): void {
    process.env.SECRET_KEY = "test-secret";
    process.env.API_URL = "back:50051";
    process.env.MAP_STORAGE_API_TOKEN = "map-token";
    process.env.UPLOADER_URL = "http://uploader.test";
    process.env.ICON_URL = "http://icon.test";
    process.env.PUSHER_URL = "http://play.test";
    process.env.FRONT_URL = "http://front.test";
    process.env.ALLOWED_CORS_ORIGIN = "*";
    process.env.VC_ANALYTICS_HASH_SECRET = "analytics-secret";
}

function withSearchPath(url: string, schema: string): string {
    const parsed = new URL(url);
    parsed.searchParams.set("options", `-c search_path=${schema}`);
    return parsed.toString();
}

function session(overrides: Partial<CampusAttendanceSession> = {}): CampusAttendanceSession {
    const startedAt = overrides.startedAt ?? new Date("2026-07-10T08:00:00.000Z");
    return {
        sessionId: "00000000-0000-0000-0000-000000000001",
        userUuid: "pg-user",
        username: "pg-user",
        email: "pg-user@example.test",
        displayName: "Postgres User",
        roomId: "room-a",
        roomName: "Room A",
        world: "world-a",
        campusMapId: 10,
        mapSlug: "map-a",
        mapName: "Map A",
        cursusId: 20,
        cursusName: "Cursus A",
        cursusSessionId: 30,
        cursusSessionName: "Cursus Session A",
        startedAt,
        connectedAt: startedAt,
        joinStatus: "connected",
        isDuplicateConnection: false,
        cameraInitialState: false,
        microphoneInitialState: false,
        lastCameraState: false,
        lastMicrophoneState: false,
        availabilityStatus: AvailabilityStatus.ONLINE,
        ipHash: "ip-hash",
        userAgentHash: "ua-hash",
        tags: ["student"],
        staffBadgeEnabled: false,
        lastSeenAt: startedAt,
        lastHeartbeatAt: startedAt,
        position: { x: 1, y: 2 },
        ...overrides,
    };
}

describePostgres("1122 PostgreSQL analytics repository", () => {
    let schema = "";
    let repository: InstanceType<
        typeof import("../../src/pusher/1122/db/repositories/PostgresAnalyticsRepository").PostgresAnalyticsRepository
    >;

    beforeEach(async () => {
        setPostgresTestEnv();
        schema = `vc_test_${Date.now()}_${Math.random().toString(16).slice(2)}`;
        const client = new Client({ connectionString: databaseUrl });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.end();
        const { PostgresAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/PostgresAnalyticsRepository"
        );
        repository = new PostgresAnalyticsRepository(withSearchPath(databaseUrl!, schema));
    });

    afterEach(async () => {
        await (repository as unknown as { pool: pg.Pool }).pool?.end();
        if (schema) {
            const client = new Client({ connectionString: databaseUrl });
            await client.connect();
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await client.end();
        }
    });

    it("migrates legacy attendance data and backfills v2 daily rollups", async () => {
        const client = new Client({ connectionString: withSearchPath(databaseUrl!, schema) });
        await client.connect();
        await client.query(
            fs.readFileSync(
                path.join(process.cwd(), "src/pusher/1122/db/migrations/001_create_virtual_campus_analytics.sql"),
                "utf8"
            )
        );
        await client.query(
            `INSERT INTO vc_users (user_uuid, email, display_name, first_seen_at, last_seen_at, source)
             VALUES ('legacy-user', 'legacy@example.test', 'Legacy User', '2026-07-10T07:00:00Z', '2026-07-10T09:00:00Z', 'test')`
        );
        await client.query(
            `INSERT INTO vc_attendance_sessions
                (session_id, user_uuid, email, display_name, room_id, room_name, world, started_at, ended_at,
                 duration_seconds, close_reason, join_status, is_duplicate_connection, camera_initial_state,
                 microphone_initial_state, last_camera_state, last_microphone_state)
             VALUES
                ('00000000-0000-0000-0000-000000000111', 'legacy-user', 'legacy@example.test', 'Legacy User',
                 'room-a', 'Room A', 'world-a', '2026-07-10T08:00:00Z', '2026-07-10T09:00:00Z',
                 3600, 'closed', 'closed', false, false, false, false, false)`
        );
        await client.end();

        await repository.initialise();

        const daily = await repository.listDailyAttendance({
            userUuid: "legacy-user",
            timezone: "Asia/Dubai",
            limit: 10,
            offset: 0,
        });
        expect(daily).toHaveLength(1);
        expect(daily[0]).toMatchObject({
            username: "Legacy User",
            sessionsCount: 1,
            totalDurationSeconds: 3600,
        });
    });

    it("persists heartbeat live state and computes dashboard metrics without placeholders", async () => {
        await repository.initialise();
        await repository.startSession(
            session({
                sessionId: "00000000-0000-0000-0000-000000000201",
                startedAt: new Date("2026-07-10T08:00:00.000Z"),
                connectedAt: new Date("2026-07-10T08:00:00.000Z"),
            })
        );
        await repository.startSession(
            session({
                sessionId: "00000000-0000-0000-0000-000000000202",
                startedAt: new Date("2026-07-10T08:30:00.000Z"),
                connectedAt: new Date("2026-07-10T08:30:00.000Z"),
            })
        );
        await repository.heartbeatSession("00000000-0000-0000-0000-000000000201", {
            availabilityStatus: AvailabilityStatus.AWAY,
            tags: ["student", "staff"],
            staffBadgeEnabled: true,
            position: { x: 42, y: 84 },
            lastSeenAt: new Date("2026-07-10T08:45:00.000Z"),
            lastHeartbeatAt: new Date("2026-07-10T08:45:00.000Z"),
        });
        await repository.closeSession(
            "00000000-0000-0000-0000-000000000201",
            "closed",
            new Date("2026-07-10T09:00:00.000Z")
        );
        await repository.closeSession(
            "00000000-0000-0000-0000-000000000202",
            "closed",
            new Date("2026-07-10T09:30:00.000Z")
        );
        await repository.addInteractionEvents([
            {
                eventId: "00000000-0000-0000-0000-000000000301",
                eventType: "followRequestMessage",
                eventCategory: "social",
                actorUserUuid: "pg-user",
                actorDisplayName: "Postgres User",
                roomId: "room-a",
                roomName: "Room A",
                world: "world-a",
                occurredAt: new Date("2026-07-10T08:40:00.000Z"),
            },
        ]);

        const stored = await repository.listSessions({ userUuid: "pg-user", limit: 10, offset: 0 });
        expect(stored.find((item) => item.sessionId.endsWith("0201"))).toMatchObject({
            availabilityStatus: AvailabilityStatus.AWAY,
            tags: ["student", "staff"],
            staffBadgeEnabled: true,
            position: { x: 42, y: 84 },
        });

        const dashboard = await repository.getAttendanceDashboard({
            from: new Date("2026-07-10T00:00:00.000Z"),
            to: new Date("2026-07-11T00:00:00.000Z"),
            timezone: "Asia/Dubai",
            limit: 10,
            offset: 0,
        });
        expect(dashboard.peakConcurrentUsers).toBe(2);
        expect(dashboard.totalInteractions).toBe(1);
        expect(dashboard.dailyTrend[0]?.interactions).toBe(1);
        expect(dashboard.activityTimeline[0]).toMatchObject({ eventType: "followRequestMessage", count: 1 });
        expect(dashboard.maps[0]?.interactionCount).toBe(1);
        expect(dashboard.cursusSessions[0]?.interactionCount).toBe(1);
    });

    it("persists decision intelligence foundation records", async () => {
        await repository.initialise();
        const bucketStart = new Date("2026-07-10T08:00:00.000Z");

        await repository.upsertHourlyAggregate({
            bucketStart,
            timezone: "Asia/Dubai",
            campusMapId: 10,
            mapSlug: "map-a",
            cursusId: 20,
            cursusSessionId: 30,
            tagSlug: "learner",
            uniqueUsers: 7,
            peakConcurrentUsers: 5,
            connectedSeconds: 7200,
            sessionCount: 8,
            successfulJoinCount: 7,
            failedJoinCount: 1,
            expiredSessionCount: 0,
            duplicateSessionCount: 1,
            interactionCount: 11,
            uniqueInteractors: 6,
            staffConnectedSeconds: 1800,
        });
        await repository.upsertHourlyAggregate({
            bucketStart: new Date("2026-07-10T09:00:00.000Z"),
            timezone: "Asia/Dubai",
            uniqueUsers: 3,
            peakConcurrentUsers: 2,
            connectedSeconds: 900,
            sessionCount: 3,
            successfulJoinCount: 3,
            failedJoinCount: 0,
            expiredSessionCount: 0,
            duplicateSessionCount: 0,
            interactionCount: 1,
            uniqueInteractors: 1,
            staffConnectedSeconds: 0,
        });
        await repository.upsertLearnerDailyEngagement({
            attendanceDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "pg-user",
            cursusId: 20,
            cursusSessionId: 30,
            connectedSeconds: 7200,
            activeSessionCount: 2,
            successfulJoinCount: 2,
            failedJoinCount: 1,
            duplicateSessionCount: 1,
            interactionCount: 3,
            uniquePeerCount: 2,
            staffInteractionCount: 1,
            mapCount: 1,
            firstConnectedAt: bucketStart,
            lastDisconnectedAt: new Date("2026-07-10T10:00:00.000Z"),
            longestSessionSeconds: 3600,
            attendanceTargetMet: true,
        });
        await repository.saveLearnerRiskSnapshot({
            id: "00000000-0000-0000-0000-000000000901",
            calculatedForDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "pg-user",
            cursusSessionId: 30,
            riskScore: 25,
            riskLevel: "Watch",
            riskFactors: { lowAttendance: 25 },
            metrics: { connectedSeconds: 7200 },
            modelVersion: "v1",
        });
        await repository.saveLearnerRiskSnapshot({
            id: "00000000-0000-0000-0000-000000000903",
            calculatedForDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "pg-all-campus-user",
            riskScore: 10,
            riskLevel: "Healthy",
            riskFactors: {},
            metrics: {},
            modelVersion: "v1",
        });
        await repository.saveLearnerRiskSnapshot({
            id: "00000000-0000-0000-0000-000000000904",
            calculatedForDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "pg-all-campus-user",
            riskScore: 25,
            riskLevel: "Watch",
            riskFactors: { lowAttendance: 25 },
            metrics: {},
            modelVersion: "v1",
        });
        await repository.upsertDashboardSetting({
            key: "attendance_target",
            value: { minimumDailyMinutes: 30 },
            updatedBy: "admin-1",
        });
        await repository.createLearnerIntervention({
            id: "00000000-0000-0000-0000-000000000902",
            userUuid: "pg-user",
            cursusSessionId: 30,
            riskSnapshot: { riskScore: 25 },
            interventionType: "mentor outreach",
            status: "open",
            priority: "medium",
            note: "Check in",
            createdBy: "admin-1",
            createdAt: bucketStart,
            updatedAt: bucketStart,
        });
        await repository.upsertAssignedLearners([
            {
                userUuid: "pg-user",
                username: "pg-user",
                displayName: "Postgres User",
                cursusId: 20,
                cursusSessionId: 30,
                source: "gateway",
                status: "active",
                assignedAt: bucketStart,
            },
        ]);

        expect(await repository.listHourlyActivity({ timezone: "Asia/Dubai", limit: 10, offset: 0 })).toMatchObject([
            { mapSlug: "map-a", uniqueUsers: 7, interactionCount: 11 },
            { campusMapId: undefined, cursusSessionId: undefined, uniqueUsers: 3 },
        ]);
        expect(
            await repository.listLearnerDailyEngagement({ userUuid: "pg-user", limit: 10, offset: 0 })
        ).toMatchObject([{ attendanceTargetMet: true, connectedSeconds: 7200 }]);
        expect(await repository.listLearnerRiskSnapshots({ userUuid: "pg-user", limit: 10, offset: 0 })).toMatchObject([
            { riskLevel: "Watch", riskScore: 25 },
        ]);
        expect(
            await repository.listLearnerRiskSnapshots({ userUuid: "pg-all-campus-user", limit: 10, offset: 0 })
        ).toMatchObject([{ id: "00000000-0000-0000-0000-000000000903", riskLevel: "Watch", riskScore: 25 }]);
        expect(await repository.getDashboardSetting("attendance_target")).toMatchObject({
            value: { minimumDailyMinutes: 30 },
        });
        expect(
            await repository.updateLearnerIntervention("00000000-0000-0000-0000-000000000902", {
                status: "resolved",
                resolutionNote: "Resolved in test",
            })
        ).toMatchObject({ status: "resolved", resolutionNote: "Resolved in test" });
        expect(await repository.listLearnerInterventions({ status: "resolved", limit: 10, offset: 0 })).toHaveLength(1);
        expect(await repository.countAssignedLearners({ cursusSessionId: 30, status: "active" })).toBe(1);
        expect(
            await repository.listAssignedLearners({ cursusSessionId: 30, status: "active", limit: 10, offset: 0 })
        ).toMatchObject([{ userUuid: "pg-user", source: "gateway" }]);
    });
});
