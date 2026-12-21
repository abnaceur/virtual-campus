import { randomUUID } from "crypto";
import type { SocketData } from "../../models/Websocket/SocketData";
import { VC_ANALYTICS_HASH_SECRET, VC_STAFF_BADGE_ENABLED } from "../../enums/EnvironmentVariable";
import { analyticsRepository } from "../db/Database";
import { AnalyticsSanitizer } from "./AnalyticsSanitizer";

export type AttendanceRequestContext = {
    userAgent?: string;
};

export class AttendanceSessionService {
    private readonly sanitizer = new AnalyticsSanitizer(VC_ANALYTICS_HASH_SECRET);
    private readonly heartbeatIntervalMs = 60_000;

    public async startSession(socketData: SocketData, requestContext: AttendanceRequestContext = {}): Promise<string> {
        const attendanceUserId = String(socketData.userUuid ?? "").trim();
        if (!attendanceUserId) {
            console.warn("1122 analytics: ATTENDANCE_OAUTH_USER_ID_MISSING", {
                roomId: socketData.roomId,
                usernamePresent: Boolean(socketData.username),
                emailPresent: Boolean(socketData.email),
            });
            throw new Error("ATTENDANCE_OAUTH_USER_ID_MISSING");
        }
        const attendanceUsername = String(socketData.username || socketData.name || "").trim() || attendanceUserId;
        const sessionId = randomUUID();
        const now = new Date();
        const liveSessions = await analyticsRepository.getLiveSessions();

        await analyticsRepository.upsertUser({
            userUuid: attendanceUserId,
            username: attendanceUsername,
            email: socketData.email,
            displayName: socketData.name,
            avatarName: socketData.name,
            cursusId: socketData.cursusId,
            cursusName: socketData.cursusName,
            cursusSessionId: socketData.cursusSessionId,
            cursusSessionName: socketData.cursusSessionName,
            firstSeenAt: now,
            lastSeenAt: now,
            lastRoomId: socketData.roomId,
            lastWorld: socketData.world,
            lastIpHash: this.sanitizer.hash(socketData.ipAddress),
            lastUserAgentHash: this.sanitizer.hash(requestContext.userAgent),
            source: "pusher",
        });

        await analyticsRepository.startSession({
            sessionId,
            userUuid: attendanceUserId,
            username: attendanceUsername,
            email: socketData.email,
            displayName: socketData.name,
            roomId: socketData.roomId,
            roomName: socketData.roomName,
            world: socketData.world,
            campusMapId: socketData.campusMapId,
            mapSlug: socketData.mapSlug,
            mapName: socketData.mapName,
            cursusId: socketData.cursusId,
            cursusName: socketData.cursusName,
            cursusSessionId: socketData.cursusSessionId,
            cursusSessionName: socketData.cursusSessionName,
            tabId: socketData.tabId,
            startedAt: now,
            joinStatus: "started",
            isDuplicateConnection: liveSessions.some(
                (session) => session.userUuid === socketData.userUuid && session.tabId === socketData.tabId
            ),
            cameraInitialState: socketData.cameraState,
            microphoneInitialState: socketData.microphoneState,
            lastCameraState: socketData.cameraState,
            lastMicrophoneState: socketData.microphoneState,
            availabilityStatus: socketData.availabilityStatus,
            ipHash: this.sanitizer.hash(socketData.ipAddress),
            userAgentHash: this.sanitizer.hash(requestContext.userAgent),
            tags: socketData.tags,
            staffBadgeEnabled: VC_STAFF_BADGE_ENABLED && socketData.tags.includes("staff"),
            lastSeenAt: now,
            lastHeartbeatAt: now,
            identitySource: "oauth_user_id",
            dimensionSource: socketData.campusMapId ? "server_context" : "unassigned",
            position: { x: socketData.position.x, y: socketData.position.y },
        });

        Object.assign(socketData, {
            analyticsSessionId: sessionId,
            analyticsJoinAt: now,
            lastAnalyticsHeartbeatAt: now,
            lastKnownPosition: { x: socketData.position.x, y: socketData.position.y },
        });

        return sessionId;
    }

    public async markJoined(sessionId: string | undefined): Promise<void> {
        if (!sessionId) return;
        try {
            await analyticsRepository.markSessionJoined(sessionId);
        } catch (error) {
            console.warn("1122 analytics: failed to mark session joined", error);
        }
    }

    public startHeartbeat(socketData: SocketData): void {
        if (socketData.analyticsHeartbeatInterval) {
            clearInterval(socketData.analyticsHeartbeatInterval);
        }
        this.heartbeat(socketData);
        socketData.analyticsHeartbeatInterval = setInterval(() => {
            this.heartbeat(socketData);
        }, this.heartbeatIntervalMs);
    }

    public stopHeartbeat(socketData: SocketData): void {
        if (socketData.analyticsHeartbeatInterval) {
            clearInterval(socketData.analyticsHeartbeatInterval);
            socketData.analyticsHeartbeatInterval = undefined;
        }
    }

    public heartbeat(socketData: SocketData): void {
        if (!socketData.analyticsSessionId) return;
        const now = new Date();
        socketData.lastAnalyticsHeartbeatAt = now;
        this.detach(
            analyticsRepository.heartbeatSession(socketData.analyticsSessionId, {
                lastCameraState: socketData.cameraState,
                lastMicrophoneState: socketData.microphoneState,
                availabilityStatus: socketData.availabilityStatus,
                lastSeenAt: now,
                lastHeartbeatAt: now,
                position: { x: socketData.position.x, y: socketData.position.y },
                tags: socketData.tags,
                staffBadgeEnabled: VC_STAFF_BADGE_ENABLED && socketData.tags.includes("staff"),
            }),
            "1122 analytics: failed to heartbeat session"
        );
    }

    public closeSession(sessionId: string | undefined, reason: string): void {
        if (!sessionId) return;
        this.detach(
            analyticsRepository.closeSession(sessionId, reason, new Date()),
            "1122 analytics: failed to close session"
        );
    }

    public markFailed(sessionId: string | undefined, reason: string): void {
        if (!sessionId) return;
        this.detach(
            analyticsRepository.markSessionFailed(sessionId, reason, new Date()),
            "1122 analytics: failed to mark session failed"
        );
    }

    private detach(promise: Promise<unknown>, message: string): void {
        promise.catch((error: unknown) => {
            console.warn(message, error);
        });
    }
}

export const attendanceSessionService = new AttendanceSessionService();
