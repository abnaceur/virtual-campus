import { describe, expect, it } from "vitest";
import type { CampusAttendanceSession } from "../../src/pusher/1122/analytics/AnalyticsTypes";
import { aggregateGatewayAttendance } from "../../src/pusher/1122/analytics/AttendanceAggregation";
import { InMemoryAnalyticsRepository } from "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository";

function attendanceSession(
    sessionId: string,
    start: string,
    end: string,
    overrides: Partial<CampusAttendanceSession> = {}
): CampusAttendanceSession {
    return {
        sessionId,
        userUuid: "oauth-user-44",
        username: "LearnerOne",
        displayName: "Learner One",
        roomId: "room-1",
        roomName: "Campus",
        world: "world-1",
        cursusId: 7,
        cursusSessionId: 12,
        campusMapId: 3,
        startedAt: new Date(start),
        connectedAt: new Date(start),
        endedAt: new Date(end),
        joinStatus: "closed",
        isDuplicateConnection: false,
        cameraInitialState: false,
        microphoneInitialState: false,
        lastCameraState: false,
        lastMicrophoneState: false,
        availabilityStatus: 0,
        ipHash: "ip",
        userAgentHash: "agent",
        tags: [],
        staffBadgeEnabled: false,
        lastSeenAt: new Date(end),
        ...overrides,
    };
}

describe("Gateway attendance aggregation", () => {
    it("merges overlapping tabs by normalized username and cursus session", () => {
        const rows = aggregateGatewayAttendance(
            [
                attendanceSession("tab-1", "2026-08-06T04:00:00.000Z", "2026-08-06T06:00:00.000Z"),
                attendanceSession("tab-2", "2026-08-06T05:00:00.000Z", "2026-08-06T07:00:00.000Z", {
                    username: "learnerone",
                    campusMapId: 8,
                }),
            ],
            "Asia/Dubai",
            new Date("2026-08-06T08:00:00.000Z")
        );

        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            username: "learnerone",
            oauthUserId: "oauth-user-44",
            cursusId: 7,
            cursusSessionId: 12,
            attendanceDate: "2026-08-06",
            uniqueConnectedSeconds: 10_800,
            sessionCount: 2,
            campusMapIds: [3, 8],
        });
    });

    it("keeps attendance for different cursus sessions separate and ignores unassigned maps", () => {
        const rows = aggregateGatewayAttendance(
            [
                attendanceSession("session-12", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z"),
                attendanceSession("session-15", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z", {
                    cursusSessionId: 15,
                }),
                attendanceSession("legacy-null-map", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z", {
                    campusMapId: null as unknown as number,
                }),
                attendanceSession("unassigned", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z", {
                    cursusId: undefined,
                    cursusSessionId: undefined,
                }),
                attendanceSession("legacy-null", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z", {
                    cursusId: null as unknown as number,
                    cursusSessionId: null as unknown as number,
                }),
            ],
            "Asia/Dubai"
        );

        expect(rows.map((row) => row.cursusSessionId)).toEqual([12, 15]);
        expect(rows.find((row) => row.cursusSessionId === 12)?.campusMapIds).toEqual([3]);
    });

    it("does not acknowledge a newer outbox generation when an older delivery finishes", async () => {
        const repository = new InMemoryAnalyticsRepository();
        const base = aggregateGatewayAttendance(
            [attendanceSession("first", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z")],
            "Asia/Dubai",
            new Date("2026-08-06T05:00:01.000Z")
        )[0];
        await repository.enqueueGatewayAttendance([base]);
        const claimed = await repository.claimGatewayAttendance(10, new Date("2099-08-06T05:00:02.000Z"));

        const newer = {
            ...base,
            uniqueConnectedSeconds: 7200,
            sourceUpdatedAt: new Date("2026-08-06T06:00:01.000Z"),
        };
        await repository.enqueueGatewayAttendance([newer]);
        await repository.markGatewayAttendanceDelivered(claimed, new Date("2026-08-06T06:00:02.000Z"));

        const next = await repository.claimGatewayAttendance(10, new Date("2099-08-06T06:00:03.000Z"));
        expect(next).toHaveLength(1);
        expect(next[0].record.uniqueConnectedSeconds).toBe(7200);
    });

    it("queues a zero-value correction when previously delivered attendance is removed", async () => {
        const repository = new InMemoryAnalyticsRepository();
        const base = aggregateGatewayAttendance(
            [attendanceSession("corrected", "2026-08-06T04:00:00.000Z", "2026-08-06T05:00:00.000Z")],
            "Asia/Dubai",
            new Date("2026-08-06T05:00:01.000Z")
        )[0];
        await repository.enqueueGatewayAttendance([base]);
        const delivered = await repository.claimGatewayAttendance(10, new Date("2099-08-06T05:00:02.000Z"));
        await repository.markGatewayAttendanceDelivered(delivered, new Date("2026-08-06T05:00:03.000Z"));

        await repository.recalculateUserDates("oauth-user-44", ["2026-08-06"], "Asia/Dubai");
        const correction = await repository.claimGatewayAttendance(10, new Date("2099-08-06T05:00:04.000Z"));

        expect(correction).toHaveLength(1);
        expect(correction[0].record).toMatchObject({
            oauthUserId: "oauth-user-44",
            uniqueConnectedSeconds: 0,
            sessionCount: 0,
            campusMapIds: [],
        });
    });
});
