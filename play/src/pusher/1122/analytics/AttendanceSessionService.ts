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

    public async startSession(socketData: SocketData, requestContext: AttendanceRequestContext = {}): Promise<string> {
        const sessionId = randomUUID();
        const now = new Date();
        const liveSessions = await analyticsRepository.getLiveSessions();

        await analyticsRepository.upsertUser({
            userUuid: socketData.userUuid,
            email: socketData.isLogged ? socketData.userUuid : undefined,
            displayName: socketData.name,
            avatarName: socketData.name,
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
            userUuid: socketData.userUuid,
            email: socketData.isLogged ? socketData.userUuid : undefined,
            displayName: socketData.name,
            roomId: socketData.roomId,
            roomName: socketData.roomName,
            world: socketData.world,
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

    public markJoined(sessionId: string | undefined): void {
        if (!sessionId) return;
        this.detach(analyticsRepository.markSessionJoined(sessionId), "1122 analytics: failed to mark session joined");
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
