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
        attendanceSessionService.markJoined(sessionId);
        attendanceSessionService.closeSession(sessionId, "test_closed");

        await vi.waitFor(async () => {
            const sessions = await analyticsRepository.listSessions({
                userUuid: "attendance-user",
                limit: 10,
                offset: 0,
            });
            expect(sessions[0]?.joinStatus).toBe("closed");
            expect(sessions[0]?.durationSeconds).toBeGreaterThanOrEqual(0);
            const daily = await analyticsRepository.listDailyAttendance({
                userUuid: "attendance-user",
                limit: 10,
                offset: 0,
            });
            expect(daily).toHaveLength(1);
            expect(daily[0].sessionsCount).toBe(1);
        });
    });

    it("merges OAuth tags with admin-assigned tags", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");

        await userTagService.assignTag("tagged-user", "staff", "admin-user");

        await expect(userTagService.getEffectiveTags("tagged-user", ["student", "admin"])).resolves.toEqual([
            "admin",
            "staff",
            "student",
        ]);
    });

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

    it("emits live updates only for visual tag assignments", async () => {
        const { userTagService } = await import("../../src/pusher/1122/tags/UserTagService");
        const { socketManager } = await import("../../src/pusher/services/SocketManager");

        const visualUpdateSpy = vi.spyOn(socketManager, "emitVisualTagLiveUpdate");

        await userTagService.assignTag("mentor-user", "mentor", "admin-user");
        expect(visualUpdateSpy).not.toHaveBeenCalled();

        await userTagService.assignTag("staff-visual-user", "staff", "admin-user");
        expect(visualUpdateSpy).toHaveBeenCalledTimes(1);
        expect(visualUpdateSpy).toHaveBeenLastCalledWith(
            "staff-visual-user",
            {
                slug: "staff",
                label: "STAFF",
                color: "#1B6EF3",
                textColor: "#FFFFFF",
            },
            ["staff"]
        );

        await userTagService.revokeTag("staff-visual-user", "staff", "admin-user");
        expect(visualUpdateSpy).toHaveBeenCalledTimes(2);
        expect(visualUpdateSpy).toHaveBeenLastCalledWith("staff-visual-user", undefined, []);
    });

    it("captures sanitized interaction events and samples movement", async () => {
        const { interactionCaptureService } = await import("../../src/pusher/1122/analytics/InteractionCaptureService");
        const { analyticsRepository } = await import("../../src/pusher/1122/db/Database");
        const data = socketData({ userUuid: "interaction-user" });
        const socket = { getUserData: () => data };

        interactionCaptureService.captureInteractionFromSocket(socket as never, "reportPlayerMessage", {
            reportedUserUuid: "target-user",
            access_token: "must-not-be-stored",
        });
        interactionCaptureService.captureMovementIfSampled(socket as never);
        await interactionCaptureService.flush();

        const events = await analyticsRepository.listInteractionEvents({
            actorUserUuid: "interaction-user",
            limit: 10,
            offset: 0,
        });
        expect(events.map((event) => event.eventType)).toContain("reportPlayerMessage");
        expect(events.map((event) => event.eventType)).toContain("user_moved_sampled");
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
