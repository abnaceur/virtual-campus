import { beforeEach, describe, expect, it, vi } from "vitest";
import { AvailabilityStatus } from "@workadventure/messages";
import type { SubMessage } from "@workadventure/messages";
import type { SocketData } from "../../src/pusher/models/Websocket/SocketData";
import { STAFF_BADGE_PLAYER_VARIABLE, VISUAL_TAG_PLAYER_VARIABLE } from "../../src/1122/StaffBadge";

function setPusherEnv() {
    process.env.SECRET_KEY = "test-secret";
    process.env.API_URL = "back:50051";
    process.env.MAP_STORAGE_API_TOKEN = "map-token";
    process.env.UPLOADER_URL = "http://uploader.test";
    process.env.ICON_URL = "http://icon.test";
    process.env.PUSHER_URL = "http://play.test";
    process.env.FRONT_URL = "http://front.test";
    process.env.ALLOWED_CORS_ORIGIN = "*";
    process.env.VC_ANALYTICS_HASH_SECRET = "analytics-secret";
    process.env.VC_ANALYTICS_BATCH_SIZE = "1";
    process.env.VC_ANALYTICS_FLUSH_INTERVAL_MS = "100";
    process.env.VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS = "30";
    process.env.VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD = "320";
}

function socketData(overrides: Partial<SocketData> = {}): SocketData {
    return {
        rejected: false,
        disconnecting: false,
        token: "",
        roomId: "room-1",
        userUuid: "user-1",
        username: "ada-git",
        email: "ada@example.test",
        isLogged: true,
        ipAddress: "127.0.0.1",
        name: "Ada",
        characterTextures: [],
        position: { x: 10, y: 20, direction: "down", moving: false },
        viewport: { top: 0, right: 100, bottom: 100, left: 0 },
        availabilityStatus: AvailabilityStatus.ONLINE,
        tabId: "tab-1",
        messages: [],
        tags: ["student"],
        visitCardUrl: null,
        userRoomToken: undefined,
        activatedInviteUser: true,
        canEdit: false,
        spaceUserId: "",
        emitInBatch: () => undefined,
        batchedMessages: { event: "", payload: [] },
        batchTimeout: null,
        listenedZones: new Set(),
        pusherRoom: undefined,
        spaces: new Set(),
        joinSpacesPromise: new Map(),
        world: "world-1",
        currentChatRoomArea: [],
        roomName: "Main",
        microphoneState: true,
        cameraState: false,
        attendeesState: false,
        queryAbortControllers: new Map(),
        canRecord: false,
        keepAliveInterval: undefined,
        ...overrides,
    };
}

function makeSocket(overrides: Partial<SocketData> = {}): {
    socket: { getUserData: () => SocketData };
    emitted: SubMessage[];
    data: SocketData;
} {
    const emitted: SubMessage[] = [];
    const data = socketData({
        emitInBatch: (payload) => {
            emitted.push(payload);
        },
        ...overrides,
    });

    return {
        socket: { getUserData: () => data },
        emitted,
        data,
    };
}

describe("1122 virtual campus analytics", () => {
    beforeEach(async () => {
        vi.resetModules();
        const { register } = await import("prom-client");
        register.clear();
        setPusherEnv();
    });

    it("tracks attendance session lifecycle and daily rollup", async () => {
        const { attendanceSessionService } = await import("../../src/pusher/1122/analytics/AttendanceSessionService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "attendance-user" });

        const sessionId = await attendanceSessionService.startSession(data, { userAgent: "vitest" });
        await attendanceSessionService.markJoined(sessionId);
        await vi.waitFor(async () => {
            const sessions = await analyticsRepository.listSessions({
                userUuid: "attendance-user",
                limit: 10,
                offset: 0,
            });
            expect(sessions[0]?.joinStatus).toBe("connected");
        });
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
        });
        attendanceSessionService.closeSession(sessionId, "test_closed");

        await vi.waitFor(async () => {
            const sessions = await analyticsRepository.listSessions({
                userUuid: "attendance-user",
                limit: 10,
                offset: 0,
            });
            expect(sessions[0]?.joinStatus).toBe("closed");
            expect(sessions[0]?.username).toBe("ada-git");
            expect(sessions[0]?.email).toBe("ada@example.test");
            expect(sessions[0]?.durationSeconds).toBeGreaterThanOrEqual(0);
            const daily = await analyticsRepository.listDailyAttendance({
                userUuid: "attendance-user",
                limit: 10,
                offset: 0,
            });
            expect(daily).toHaveLength(1);
            expect(daily[0].sessionsCount).toBe(1);
            expect(daily[0].username).toBe("ada-git");
        });
    });

    it("rejects authenticated attendance when the OAuth user ID is missing", async () => {
        const { attendanceSessionService } = await import("../../src/pusher/1122/analytics/AttendanceSessionService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "", username: "username-only" });

        await expect(attendanceSessionService.startSession(data, { userAgent: "vitest" })).rejects.toThrow(
            "ATTENDANCE_OAUTH_USER_ID_MISSING"
        );

        const sessions = await analyticsRepository.listSessions({ username: "username-only", limit: 10, offset: 0 });
        expect(sessions).toHaveLength(0);
    });

    it("stores username as a display snapshot while grouping by OAuth user ID", async () => {
        const { attendanceSessionService } = await import("../../src/pusher/1122/analytics/AttendanceSessionService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "username-user", username: "trusted-git", name: "Mutable Player" });

        const sessionId = await attendanceSessionService.startSession(data, { userAgent: "vitest" });
        await attendanceSessionService.markJoined(sessionId);
        await vi.waitFor(async () => {
            const sessions = await analyticsRepository.listSessions({
                userUuid: "username-user",
                limit: 10,
                offset: 0,
            });
            expect(sessions[0]?.joinStatus).toBe("connected");
        });
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
        });
        attendanceSessionService.closeSession(sessionId, "test_closed");

        await vi.waitFor(async () => {
            const daily = await analyticsRepository.listDailyAttendance({
                username: "trusted-git",
                limit: 10,
                offset: 0,
            });
            expect(daily[0]?.username).toBe("trusted-git");
            expect(daily[0]?.displayName).toBe("Mutable Player");
        });
    });

    it("keeps two OAuth users with the same username separate", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();

        await Promise.all(
            ["oauth-user-a", "oauth-user-b"].map(async (userUuid, index) => {
                const startedAt = new Date(`2026-07-10T0${8 + index}:00:00.000Z`);
                await repository.startSession({
                    sessionId: `00000000-0000-0000-0000-00000000004${index}`,
                    userUuid,
                    username: "shared-login",
                    displayName: "Shared Login",
                    roomId: "room-1",
                    roomName: "Main",
                    world: "world-1",
                    startedAt,
                    connectedAt: startedAt,
                    endedAt: new Date(startedAt.getTime() + 1800_000),
                    durationSeconds: 1800,
                    joinStatus: "closed",
                    isDuplicateConnection: false,
                    cameraInitialState: false,
                    microphoneInitialState: false,
                    lastCameraState: false,
                    lastMicrophoneState: false,
                    availabilityStatus: AvailabilityStatus.ONLINE,
                    ipHash: "",
                    userAgentHash: "",
                    tags: [],
                    staffBadgeEnabled: false,
                    lastSeenAt: new Date(startedAt.getTime() + 1800_000),
                });
            })
        );

        const summaries = await repository.listUserAttendanceSummaries({
            search: "shared-login",
            limit: 10,
            offset: 0,
        });
        expect(summaries.items.map((item) => item.userUuid).sort()).toEqual(["oauth-user-a", "oauth-user-b"]);
    });

    it("does not count failed joins as attendance", async () => {
        const { attendanceSessionService } = await import("../../src/pusher/1122/analytics/AttendanceSessionService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "failed-user" });

        const sessionId = await attendanceSessionService.startSession(data, { userAgent: "vitest" });
        attendanceSessionService.markFailed(sessionId, "join_room_failed");

        await vi.waitFor(async () => {
            const daily = await analyticsRepository.listDailyAttendance({
                userUuid: "failed-user",
                limit: 10,
                offset: 0,
            });
            expect(daily).toHaveLength(0);
        });
    });

    it("stores decision intelligence aggregate, risk, setting and intervention records in memory", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const bucketStart = new Date("2026-07-10T08:00:00.000Z");

        await repository.upsertHourlyAggregate({
            bucketStart,
            timezone: "Asia/Dubai",
            campusMapId: 1,
            mapSlug: "main",
            cursusId: 2,
            cursusSessionId: 3,
            tagSlug: "learner",
            uniqueUsers: 12,
            peakConcurrentUsers: 8,
            connectedSeconds: 3600,
            sessionCount: 14,
            successfulJoinCount: 13,
            failedJoinCount: 1,
            expiredSessionCount: 0,
            duplicateSessionCount: 2,
            interactionCount: 20,
            uniqueInteractors: 9,
            staffConnectedSeconds: 600,
        });
        await repository.upsertHourlyAggregate({
            bucketStart: new Date("2026-07-10T09:00:00.000Z"),
            timezone: "Asia/Dubai",
            uniqueUsers: 4,
            peakConcurrentUsers: 3,
            connectedSeconds: 1200,
            sessionCount: 4,
            successfulJoinCount: 4,
            failedJoinCount: 0,
            expiredSessionCount: 0,
            duplicateSessionCount: 0,
            interactionCount: 2,
            uniqueInteractors: 2,
            staffConnectedSeconds: 0,
        });
        await repository.upsertLearnerDailyEngagement({
            attendanceDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "learner-1",
            cursusId: 2,
            cursusSessionId: 3,
            connectedSeconds: 3600,
            activeSessionCount: 2,
            successfulJoinCount: 2,
            failedJoinCount: 1,
            duplicateSessionCount: 0,
            interactionCount: 5,
            uniquePeerCount: 3,
            staffInteractionCount: 1,
            mapCount: 2,
            firstConnectedAt: bucketStart,
            lastDisconnectedAt: new Date("2026-07-10T09:00:00.000Z"),
            longestSessionSeconds: 2400,
            attendanceTargetMet: true,
        });
        await repository.saveLearnerRiskSnapshot({
            id: "00000000-0000-0000-0000-000000000901",
            calculatedForDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "learner-1",
            cursusSessionId: 3,
            riskScore: 50,
            riskLevel: "At risk",
            riskFactors: { inactivity: 30, lowAttendance: 20 },
            metrics: { connectedSeconds: 3600 },
            modelVersion: "v1",
        });
        await repository.saveLearnerRiskSnapshot({
            id: "00000000-0000-0000-0000-000000000903",
            calculatedForDate: "2026-07-10",
            timezone: "Asia/Dubai",
            userUuid: "learner-2",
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
            userUuid: "learner-2",
            riskScore: 25,
            riskLevel: "Watch",
            riskFactors: { lowAttendance: 25 },
            metrics: {},
            modelVersion: "v1",
        });
        await repository.upsertDashboardSetting({
            key: "risk_model",
            value: { inactivityDays: 3 },
            updatedBy: "admin-1",
        });
        await repository.createLearnerIntervention({
            id: "00000000-0000-0000-0000-000000000902",
            userUuid: "learner-1",
            cursusSessionId: 3,
            riskSnapshot: { riskScore: 50 },
            interventionType: "attendance follow-up",
            status: "open",
            priority: "high",
            note: "Follow up with learner",
            createdBy: "admin-1",
            createdAt: bucketStart,
            updatedAt: bucketStart,
        });
        await repository.upsertAssignedLearners([
            {
                userUuid: "learner-1",
                username: "learner-one",
                displayName: "Learner One",
                cursusId: 2,
                cursusSessionId: 3,
                source: "gateway",
                status: "active",
                assignedAt: bucketStart,
            },
        ]);
        const updatedIntervention = await repository.updateLearnerIntervention("00000000-0000-0000-0000-000000000902", {
            status: "in progress",
            assignedAdminUuid: "admin-2",
            updatedAt: new Date("2026-07-10T10:00:00.000Z"),
        });

        const hourlyActivity = await repository.listHourlyActivity({ timezone: "Asia/Dubai", limit: 10, offset: 0 });
        expect(hourlyActivity).toMatchObject([
            { mapSlug: "main", uniqueUsers: 12, failedJoinCount: 1 },
            { uniqueUsers: 4 },
        ]);
        expect(hourlyActivity[1]?.campusMapId).toBeUndefined();
        expect(hourlyActivity[1]?.cursusSessionId).toBeUndefined();
        expect(
            await repository.listLearnerDailyEngagement({ userUuid: "learner-1", limit: 10, offset: 0 })
        ).toMatchObject([{ attendanceTargetMet: true, uniquePeerCount: 3 }]);
        expect(
            await repository.listLearnerRiskSnapshots({ userUuid: "learner-1", limit: 10, offset: 0 })
        ).toMatchObject([{ riskLevel: "At risk", riskScore: 50 }]);
        expect(
            await repository.listLearnerRiskSnapshots({ userUuid: "learner-2", limit: 10, offset: 0 })
        ).toMatchObject([{ id: "00000000-0000-0000-0000-000000000903", riskLevel: "Watch", riskScore: 25 }]);
        expect(await repository.getDashboardSetting("risk_model")).toMatchObject({
            value: { inactivityDays: 3 },
            updatedBy: "admin-1",
        });
        expect(updatedIntervention).toMatchObject({ status: "in progress", assignedAdminUuid: "admin-2" });
        expect(await repository.listLearnerInterventions({ status: "in progress", limit: 10, offset: 0 })).toHaveLength(
            1
        );
        expect(await repository.countAssignedLearners({ cursusSessionId: 3, status: "active" })).toBe(1);
        expect(
            await repository.listAssignedLearners({ cursusSessionId: 3, status: "active", limit: 10, offset: 0 })
        ).toMatchObject([{ userUuid: "learner-1", source: "gateway" }]);
    });

    it("merges overlapping tabs into unique connected time", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const base = socketData({ userUuid: "overlap-user", username: "overlap" });
        const start = new Date("2026-07-10T05:00:00.000Z");
        const end = new Date("2026-07-10T06:00:00.000Z");

        await repository.startSession({
            sessionId: "00000000-0000-0000-0000-000000000001",
            userUuid: base.userUuid,
            username: base.username,
            email: base.email,
            displayName: base.name,
            roomId: base.roomId,
            roomName: base.roomName,
            world: base.world,
            startedAt: start,
            connectedAt: start,
            endedAt: end,
            durationSeconds: 3600,
            joinStatus: "closed",
            isDuplicateConnection: false,
            cameraInitialState: false,
            microphoneInitialState: false,
            lastCameraState: false,
            lastMicrophoneState: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            ipHash: "",
            userAgentHash: "",
            tags: [],
            staffBadgeEnabled: false,
            lastSeenAt: end,
        });
        await repository.startSession({
            sessionId: "00000000-0000-0000-0000-000000000002",
            userUuid: base.userUuid,
            username: base.username,
            email: base.email,
            displayName: base.name,
            roomId: "room-2",
            roomName: "Second",
            world: base.world,
            startedAt: new Date("2026-07-10T05:15:00.000Z"),
            connectedAt: new Date("2026-07-10T05:15:00.000Z"),
            endedAt: new Date("2026-07-10T05:45:00.000Z"),
            durationSeconds: 1800,
            joinStatus: "closed",
            isDuplicateConnection: false,
            cameraInitialState: false,
            microphoneInitialState: false,
            lastCameraState: false,
            lastMicrophoneState: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            ipHash: "",
            userAgentHash: "",
            tags: [],
            staffBadgeEnabled: false,
            lastSeenAt: end,
        });

        const daily = await repository.listDailyAttendance({ userUuid: "overlap-user", limit: 10, offset: 0 });
        expect(daily).toHaveLength(1);
        expect(daily[0].sessionsCount).toBe(2);
        expect(daily[0].totalDurationSeconds).toBe(3600);
    });

    it("groups username changes by OAuth user ID", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const firstStart = new Date("2026-07-10T08:00:00.000Z");
        const secondStart = new Date("2026-07-10T10:00:00.000Z");

        await Promise.all(
            (
                [
                    ["00000000-0000-0000-0000-000000000011", "old-name", firstStart],
                    ["00000000-0000-0000-0000-000000000012", "new-name", secondStart],
                ] as const
            ).map(async ([sessionId, username, start]) => {
                await repository.startSession({
                    sessionId,
                    userUuid: "stable-oauth-id",
                    username,
                    email: "stable@example.test",
                    displayName: username,
                    roomId: "room-1",
                    roomName: "Main",
                    world: "world-1",
                    startedAt: start,
                    connectedAt: start,
                    endedAt: new Date(start.getTime() + 1800_000),
                    durationSeconds: 1800,
                    joinStatus: "closed",
                    isDuplicateConnection: false,
                    cameraInitialState: false,
                    microphoneInitialState: false,
                    lastCameraState: false,
                    lastMicrophoneState: false,
                    availabilityStatus: AvailabilityStatus.ONLINE,
                    ipHash: "",
                    userAgentHash: "",
                    tags: [],
                    staffBadgeEnabled: false,
                    lastSeenAt: new Date(start.getTime() + 1800_000),
                });
            })
        );

        const summaries = await repository.listUserAttendanceSummaries({
            userUuid: "stable-oauth-id",
            limit: 10,
            offset: 0,
        });
        expect(summaries.total).toBe(1);
        expect(summaries.items[0]).toMatchObject({
            userUuid: "stable-oauth-id",
            daysAttended: 1,
            totalConnectedSeconds: 3600,
        });
    });

    it("does not double-count partially overlapping concurrent sessions", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const windows = [
            ["00000000-0000-0000-0000-000000000021", "2026-07-10T09:00:00.000Z", "2026-07-10T10:00:00.000Z"],
            ["00000000-0000-0000-0000-000000000022", "2026-07-10T09:30:00.000Z", "2026-07-10T10:30:00.000Z"],
        ] as const;

        await Promise.all(
            windows.map(async ([sessionId, startIso, endIso]) => {
                await repository.startSession({
                    sessionId,
                    userUuid: "concurrent-user",
                    username: "concurrent",
                    displayName: "Concurrent",
                    roomId: "room-1",
                    roomName: "Main",
                    world: "world-1",
                    startedAt: new Date(startIso),
                    connectedAt: new Date(startIso),
                    endedAt: new Date(endIso),
                    durationSeconds: 3600,
                    joinStatus: "closed",
                    isDuplicateConnection: false,
                    cameraInitialState: false,
                    microphoneInitialState: false,
                    lastCameraState: false,
                    lastMicrophoneState: false,
                    availabilityStatus: AvailabilityStatus.ONLINE,
                    ipHash: "",
                    userAgentHash: "",
                    tags: [],
                    staffBadgeEnabled: false,
                    lastSeenAt: new Date(endIso),
                });
            })
        );

        const daily = await repository.listDailyAttendance({
            userUuid: "concurrent-user",
            timezone: "UTC",
            limit: 10,
            offset: 0,
        });
        expect(daily[0]).toMatchObject({
            sessionsCount: 2,
            totalDurationSeconds: 5400,
        });
    });

    it("expires stale sessions at last heartbeat and is idempotent", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        await repository.startSession({
            sessionId: "00000000-0000-0000-0000-000000000031",
            userUuid: "stale-user",
            username: "stale",
            displayName: "Stale",
            roomId: "room-1",
            roomName: "Main",
            world: "world-1",
            startedAt: new Date("2026-07-10T08:00:00.000Z"),
            connectedAt: new Date("2026-07-10T08:00:00.000Z"),
            joinStatus: "connected",
            isDuplicateConnection: false,
            cameraInitialState: false,
            microphoneInitialState: false,
            lastCameraState: false,
            lastMicrophoneState: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            ipHash: "",
            userAgentHash: "",
            tags: [],
            staffBadgeEnabled: false,
            lastSeenAt: new Date("2026-07-10T08:02:00.000Z"),
            lastHeartbeatAt: new Date("2026-07-10T08:02:00.000Z"),
        });

        await expect(repository.finalizeStaleSessions(new Date("2026-07-10T08:06:00.000Z"))).resolves.toBe(1);
        await expect(repository.finalizeStaleSessions(new Date("2026-07-10T08:10:00.000Z"))).resolves.toBe(0);

        const sessions = await repository.listSessions({ userUuid: "stale-user", limit: 10, offset: 0 });
        expect(sessions[0]).toMatchObject({
            joinStatus: "expired",
            endedAt: new Date("2026-07-10T08:02:00.000Z"),
            durationSeconds: 120,
        });
    });

    it("splits cross-midnight sessions by Dubai local date", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const start = new Date("2026-07-10T19:30:00.000Z");
        const end = new Date("2026-07-10T20:30:00.000Z");

        await repository.startSession({
            sessionId: "00000000-0000-0000-0000-000000000003",
            userUuid: "midnight-user",
            username: "midnight",
            email: "midnight@example.test",
            displayName: "Midnight",
            roomId: "room-1",
            roomName: "Main",
            world: "world-1",
            startedAt: start,
            connectedAt: start,
            endedAt: end,
            durationSeconds: 3600,
            joinStatus: "closed",
            isDuplicateConnection: false,
            cameraInitialState: false,
            microphoneInitialState: false,
            lastCameraState: false,
            lastMicrophoneState: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            ipHash: "",
            userAgentHash: "",
            tags: [],
            staffBadgeEnabled: false,
            lastSeenAt: end,
        });

        const daily = await repository.listDailyAttendance({
            userUuid: "midnight-user",
            timezone: "Asia/Dubai",
            limit: 10,
            offset: 0,
        });
        expect(daily.map((row) => [row.date, row.totalDurationSeconds])).toEqual([
            ["2026-07-11", 1800],
            ["2026-07-10", 1800],
        ]);
    });

    it("applies dimension filters before calendar and dashboard aggregates", async () => {
        const { InMemoryAnalyticsRepository } = await import(
            "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository"
        );
        const repository = new InMemoryAnalyticsRepository();
        const baseSession = {
            userUuid: "filtered-user",
            username: "filtered",
            email: "filtered@example.test",
            displayName: "Filtered User",
            roomId: "room-1",
            roomName: "Main",
            world: "world-1",
            cursusId: 7,
            cursusName: "Core",
            cursusSessionId: 70,
            cursusSessionName: "Core July",
            joinStatus: "closed" as const,
            isDuplicateConnection: false,
            cameraInitialState: false,
            microphoneInitialState: false,
            lastCameraState: false,
            lastMicrophoneState: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            ipHash: "",
            userAgentHash: "",
            tags: [],
            staffBadgeEnabled: false,
        };

        await repository.startSession({
            ...baseSession,
            sessionId: "00000000-0000-0000-0000-000000000101",
            campusMapId: 10,
            mapSlug: "map-a",
            mapName: "Map A",
            startedAt: new Date("2026-07-10T08:00:00.000Z"),
            connectedAt: new Date("2026-07-10T08:00:00.000Z"),
            endedAt: new Date("2026-07-10T09:00:00.000Z"),
            durationSeconds: 3600,
            lastSeenAt: new Date("2026-07-10T09:00:00.000Z"),
        });
        await repository.startSession({
            ...baseSession,
            sessionId: "00000000-0000-0000-0000-000000000102",
            campusMapId: 20,
            mapSlug: "map-b",
            mapName: "Map B",
            startedAt: new Date("2026-07-10T08:30:00.000Z"),
            connectedAt: new Date("2026-07-10T08:30:00.000Z"),
            endedAt: new Date("2026-07-10T09:30:00.000Z"),
            durationSeconds: 3600,
            lastSeenAt: new Date("2026-07-10T09:30:00.000Z"),
        });
        await repository.addInteractionEvents([
            {
                eventId: "00000000-0000-0000-0000-000000000201",
                eventType: "followRequestMessage",
                eventCategory: "social",
                actorUserUuid: "filtered-user",
                actorDisplayName: "Filtered User",
                roomId: "room-1",
                roomName: "Main",
                world: "world-1",
                occurredAt: new Date("2026-07-10T08:40:00.000Z"),
            },
            {
                eventId: "00000000-0000-0000-0000-000000000202",
                eventType: "chatMessage",
                eventCategory: "chat",
                actorUserUuid: "filtered-user",
                actorDisplayName: "Filtered User",
                roomId: "room-1",
                roomName: "Main",
                world: "world-1",
                occurredAt: new Date("2026-07-10T09:10:00.000Z"),
            },
        ]);

        const unfilteredCalendar = await repository.getUserAttendanceCalendar({
            userUuid: "filtered-user",
            month: "2026-07",
            timezone: "UTC",
        });
        const filteredCalendar = await repository.getUserAttendanceCalendar({
            userUuid: "filtered-user",
            month: "2026-07",
            timezone: "UTC",
            campusMapId: 10,
        });
        expect(unfilteredCalendar.days[0]?.connectedSeconds).toBe(5400);
        expect(filteredCalendar.days[0]?.connectedSeconds).toBe(3600);
        expect(filteredCalendar.days[0]?.maps).toEqual([
            expect.objectContaining({ campusMapId: 10, connectedSeconds: 3600 }),
        ]);

        const dashboard = await repository.getAttendanceDashboard({
            from: new Date("2026-07-10T00:00:00.000Z"),
            to: new Date("2026-07-11T00:00:00.000Z"),
            campusMapId: 10,
            timezone: "UTC",
            limit: 10,
            offset: 0,
        });
        expect(dashboard.peakConcurrentUsers).toBe(1);
        expect(dashboard.totalInteractions).toBe(1);
        expect(dashboard.dailyTrend[0]).toMatchObject({ interactions: 1, connectedSeconds: 3600 });
        expect(dashboard.activityTimeline).toEqual([
            expect.objectContaining({ eventType: "followRequestMessage", count: 1 }),
        ]);
        expect(dashboard.maps[0]).toMatchObject({ campusMapId: 10, interactionCount: 1 });
        expect(dashboard.cursusSessions[0]).toMatchObject({ cursusSessionId: 70, interactionCount: 1 });
    });

    it("merges OAuth tags with admin-assigned tags", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");

        await userTagService.assignTag("tagged-user", "staff", "admin-user");

        await expect(userTagService.getEffectiveTags("tagged-user", ["student", "admin"])).resolves.toEqual([
            "admin",
            "staff",
            "student",
        ]);
    }, 15_000);

    it("seeds predefined tags idempotently and blocks assigning inactive tags", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");

        await userTagService.syncPredefinedTags();
        await userTagService.syncPredefinedTags();
        const available = await userTagService.getAvailableTags();
        expect(available.find((tag) => tag.slug === "staff")?.visualBadgeEnabled).toBe(true);

        await userTagService.createTag(
            {
                slug: "coach",
                label: "Coach",
                description: "Campus coach",
                category: "community",
                color: "#1B6EF3",
                textColor: "#FFFFFF",
                visualBadgeEnabled: false,
                system: false,
                active: false,
                sortOrder: 500,
            },
            "admin-user"
        );

        await expect(userTagService.assignTag("inactive-user", "coach", "admin-user")).rejects.toThrow("TAG_INACTIVE");

        const activeTags = await userTagService.getAvailableTags();
        const allTags = await userTagService.getAllTags();
        expect(activeTags.find((tag) => tag.slug === "coach")).toBeUndefined();
        expect(allTags.find((tag) => tag.slug === "coach")).toBeDefined();
    });

    it("creates, updates, and protects system tag definitions", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");

        const created = await userTagService.createTag(
            {
                slug: "speaker-guest",
                label: "Speaker Guest",
                description: "Temporary speaker profile",
                category: "event",
                color: "#123456",
                textColor: "#FFFFFF",
                visualBadgeEnabled: false,
                system: false,
                active: true,
                sortOrder: 210,
            },
            "admin-user"
        );
        expect(created.slug).toBe("speaker-guest");

        const updated = await userTagService.updateTag(
            "speaker-guest",
            { label: "Speaker Guest Updated", color: "#654321", sortOrder: 220 },
            "admin-user"
        );
        expect(updated.after.label).toBe("Speaker Guest Updated");
        expect(updated.after.color).toBe("#654321");

        await expect(userTagService.deleteTag("staff", "admin-user")).rejects.toThrow("SYSTEM_TAG_CANNOT_BE_DELETED");
        await expect(userTagService.deleteTag("speaker-guest", "admin-user")).resolves.toBeUndefined();
        await expect(userTagService.getTag("speaker-guest")).resolves.toBeUndefined();
    });

    it("emits live tag updates for every assignment and visual updates for badge tags", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        const tagUpdateSpy = vi.spyOn(socketManager, "emitTagLiveUpdate");
        const visualUpdateSpy = vi.spyOn(socketManager, "emitVisualTagLiveUpdate");

        await userTagService.assignTag("mentor-user", "mentor", "admin-user");
        expect(tagUpdateSpy).toHaveBeenLastCalledWith("mentor-user", "mentor", true);
        expect(visualUpdateSpy).not.toHaveBeenCalled();

        await userTagService.assignTag("staff-visual-user", "staff", "admin-user");
        expect(visualUpdateSpy).toHaveBeenCalledTimes(1);
        expect(visualUpdateSpy).toHaveBeenLastCalledWith("staff-visual-user", {
            slug: "staff",
            label: "STAFF",
            color: "#1B6EF3",
            textColor: "#FFFFFF",
        });
        expect(tagUpdateSpy).toHaveBeenLastCalledWith("staff-visual-user", "staff", true);

        await userTagService.revokeTag("staff-visual-user", "staff", "admin-user");
        expect(visualUpdateSpy).toHaveBeenCalledTimes(2);
        expect(visualUpdateSpy).toHaveBeenLastCalledWith("staff-visual-user", undefined);
        expect(tagUpdateSpy).toHaveBeenLastCalledWith("staff-visual-user", "staff", false);
    });

    it("persists a visual tag and updates an active user and room observers without reconnecting", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        const activeUser = makeSocket({
            userUuid: "live-tag-user",
            userId: 43,
            tags: ["student"],
        });
        const observer = makeSocket({
            userUuid: "live-tag-observer",
            userId: 44,
            tags: ["student"],
        });

        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map([
            [
                "room-1",
                {
                    getListeners: () => new Set([activeUser.socket, observer.socket]),
                },
            ],
        ]);

        await userTagService.assignTag("live-tag-user", "staff", "admin-user");

        await expect(userTagService.getEffectiveTags("live-tag-user", ["student"])).resolves.toEqual([
            "staff",
            "student",
        ]);
        expect(activeUser.data.tags).toEqual(["student", "staff"]);
        expect(activeUser.emitted).toContainEqual({
            message: {
                $case: "playerTagsUpdatedMessage",
                playerTagsUpdatedMessage: { tags: ["student", "staff"] },
            },
        });

        const visualUpdates = observer.emitted.filter(
            (payload) =>
                payload.message?.$case === "playerDetailsUpdatedMessage" &&
                payload.message.playerDetailsUpdatedMessage.details?.setVariable?.name === VISUAL_TAG_PLAYER_VARIABLE
        );
        expect(visualUpdates).toHaveLength(1);
        const visualUpdate = visualUpdates[0]?.message;
        if (!visualUpdate || visualUpdate.$case !== "playerDetailsUpdatedMessage") {
            throw new Error("Expected visual tag update for active user");
        }
        expect(visualUpdate.playerDetailsUpdatedMessage.userId).toBe(43);
        expect(JSON.parse(visualUpdate.playerDetailsUpdatedMessage.details?.setVariable?.value ?? "null")).toEqual({
            slug: "staff",
            label: "STAFF",
            color: "#1B6EF3",
            textColor: "#FFFFFF",
        });
    });

    it("restores and broadcasts a persisted visual tag when an offline user joins later", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map();
        await userTagService.assignTag("offline-tag-user", "staff", "admin-user");

        const effectiveTags = await userTagService.getEffectiveTags("offline-tag-user", ["student"]);
        expect(effectiveTags).toEqual(["staff", "student"]);

        const joinedUser = makeSocket({
            userUuid: "offline-tag-user",
            userId: 45,
            tags: effectiveTags,
            pusherRoom: {} as never,
        });
        const observer = makeSocket({
            userUuid: "offline-tag-observer",
            userId: 46,
            tags: ["student"],
        });
        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map([
            [
                "room-1",
                {
                    getListeners: () => new Set([joinedUser.socket, observer.socket]),
                },
            ],
        ]);

        await socketManager.emitJoinedUserVisualTagUpdate(joinedUser.data, false);

        const visualUpdate = observer.emitted.find(
            (payload) =>
                payload.message?.$case === "playerDetailsUpdatedMessage" &&
                payload.message.playerDetailsUpdatedMessage.details?.setVariable?.name === VISUAL_TAG_PLAYER_VARIABLE
        )?.message;
        if (!visualUpdate || visualUpdate.$case !== "playerDetailsUpdatedMessage") {
            throw new Error("Expected visual tag update for joined user");
        }
        expect(visualUpdate.playerDetailsUpdatedMessage.userId).toBe(45);
        expect(JSON.parse(visualUpdate.playerDetailsUpdatedMessage.details?.setVariable?.value ?? "null")).toEqual({
            slug: "staff",
            label: "STAFF",
            color: "#1B6EF3",
            textColor: "#FFFFFF",
        });
    });

    it("captures only registered deterministic interactions and excludes movement", async () => {
        const { interactionCaptureService } = await import("../../src/pusher/1122/analytics/InteractionCaptureService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "interaction-user", username: "interaction-user" });
        const socket = { getUserData: () => data };

        interactionCaptureService.captureInteractionFromSocket(socket as never, "publicEvent", {
            access_token: "must-not-be-stored",
        });
        interactionCaptureService.captureMovementIfSampled(socket as never);
        await interactionCaptureService.flush();

        const events = await analyticsRepository.listInteractionEvents({
            actorUserUuid: "interaction-user",
            limit: 10,
            offset: 0,
        });
        expect(events.map((event) => event.eventType)).toEqual(["map.action.triggered"]);
        expect(events[0].metadata).not.toHaveProperty("access_token");
    });

    it("pushes live staff badge updates to online users without reconnect", async () => {
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        const staff = makeSocket({
            userUuid: "staff-user",
            userId: 41,
            tags: ["student"],
        });
        const observer = makeSocket({
            userUuid: "observer-user",
            userId: 99,
            tags: ["student"],
        });

        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map([
            [
                "room-1",
                {
                    getListeners: () => new Set([staff.socket, observer.socket]),
                },
            ],
        ]);

        socketManager.emitStaffBadgeLiveUpdate("staff-user", true);

        expect(staff.data.tags).toContain("staff");
        expect(observer.data.tags).not.toContain("staff");
        expect(staff.emitted).toContainEqual({
            message: {
                $case: "playerTagsUpdatedMessage",
                playerTagsUpdatedMessage: { tags: ["student", "staff"] },
            },
        });

        const staffUpdate = observer.emitted.at(-1)?.message;
        expect(staffUpdate?.$case).toBe("playerDetailsUpdatedMessage");
        if (!staffUpdate || staffUpdate.$case !== "playerDetailsUpdatedMessage") {
            throw new Error("Expected player details updated message");
        }
        expect(staffUpdate.playerDetailsUpdatedMessage.userId).toBe(41);
        expect(staffUpdate.playerDetailsUpdatedMessage.details?.setVariable).toMatchObject({
            name: STAFF_BADGE_PLAYER_VARIABLE,
            value: "true",
            public: true,
            persist: false,
        });

        socketManager.emitStaffBadgeLiveUpdate("staff-user", false);
        expect(staff.data.tags).not.toContain("staff");
        const removedUpdate = observer.emitted.at(-1)?.message;
        expect(removedUpdate?.$case).toBe("playerDetailsUpdatedMessage");
        if (!removedUpdate || removedUpdate.$case !== "playerDetailsUpdatedMessage") {
            throw new Error("Expected player details updated message");
        }
        expect(removedUpdate.playerDetailsUpdatedMessage.details?.setVariable?.value).toBe("false");
    }, 15000);

    it("clears in-memory tags when the live visual tag update has no remaining tags", async () => {
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        const staff = makeSocket({
            userUuid: "staff-user",
            userId: 41,
            tags: ["staff"],
        });

        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map([
            [
                "room-1",
                {
                    getListeners: () => new Set([staff.socket]),
                },
            ],
        ]);

        socketManager.emitVisualTagLiveUpdate("staff-user", undefined, []);

        expect(staff.data.tags).toEqual([]);
        expect(staff.emitted).toContainEqual({
            message: {
                $case: "playerTagsUpdatedMessage",
                playerTagsUpdatedMessage: { tags: [] },
            },
        });
        expect(staff.emitted.at(-1)?.message).toMatchObject({
            $case: "playerDetailsUpdatedMessage",
            playerDetailsUpdatedMessage: {
                userId: 41,
                details: {
                    setVariable: {
                        name: STAFF_BADGE_PLAYER_VARIABLE,
                        value: "false",
                    },
                },
            },
        });
    });

    it("pushes the primary visual tag variables after a user joins with existing tags", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        await userTagService.createTag(
            {
                slug: "teacher",
                label: "Teacher",
                description: "Teaching staff",
                category: "community",
                color: "#0F766E",
                textColor: "#FFFFFF",
                visualBadgeEnabled: true,
                system: false,
                active: true,
                sortOrder: 60,
            },
            "admin-user"
        );

        const teacher = makeSocket({
            userUuid: "teacher-user",
            userId: 42,
            tags: ["student", "teacher"],
            pusherRoom: {} as never,
        });
        const observer = makeSocket({
            userUuid: "observer-user",
            userId: 99,
            tags: ["student"],
        });

        (socketManager as unknown as { rooms: Map<string, { getListeners: () => Set<unknown> }> }).rooms = new Map([
            [
                "room-1",
                {
                    getListeners: () => new Set([teacher.socket, observer.socket]),
                },
            ],
        ]);

        await socketManager.emitJoinedUserVisualTagUpdate(teacher.data, false);

        const visualUpdate = observer.emitted.find((payload) => {
            const message = payload.message;
            return (
                message?.$case === "playerDetailsUpdatedMessage" &&
                message.playerDetailsUpdatedMessage.details?.setVariable?.name === VISUAL_TAG_PLAYER_VARIABLE
            );
        })?.message;

        expect(visualUpdate?.$case).toBe("playerDetailsUpdatedMessage");
        if (!visualUpdate || visualUpdate.$case !== "playerDetailsUpdatedMessage") {
            throw new Error("Expected visual tag update");
        }
        expect(visualUpdate.playerDetailsUpdatedMessage.userId).toBe(42);
        expect(JSON.parse(visualUpdate.playerDetailsUpdatedMessage.details?.setVariable?.value ?? "null")).toEqual({
            slug: "teacher",
            label: "TEACHER",
            color: "#0F766E",
            textColor: "#FFFFFF",
        });
    });
});
