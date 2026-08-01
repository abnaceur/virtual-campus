import { randomUUID } from "crypto";
import type { Socket } from "../../services/SocketManager";
import {
    VC_ANALYTICS_BATCH_SIZE,
    VC_ANALYTICS_CAPTURE_INTERACTIONS,
    VC_ANALYTICS_CAPTURE_MOVEMENT,
    VC_ANALYTICS_FLUSH_INTERVAL_MS,
    VC_ANALYTICS_MAX_QUEUE_SIZE,
    VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD,
    VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS,
    VC_ANALYTICS_ENABLED,
    VC_ANALYTICS_HASH_SECRET,
} from "../../enums/EnvironmentVariable";
import { analyticsRepository } from "../db/Database";
import type { CampusInteractionEvent } from "./AnalyticsTypes";
import { AnalyticsSanitizer } from "./AnalyticsSanitizer";
import {
    CAMPUS_INTERACTION_CATEGORY,
    interactionTypeForSourceEvent,
    normalizeInteractionUsername,
} from "./InteractionTypes";

export class InteractionCaptureService {
    private readonly sanitizer = new AnalyticsSanitizer(VC_ANALYTICS_HASH_SECRET);
    private readonly queue: CampusInteractionEvent[] = [];
    private droppedEvents = 0;
    private flushTimer: NodeJS.Timeout | undefined;

    public captureInteractionFromSocket(socket: Socket, eventType: string, metadata?: Record<string, unknown>): void {
        if (!VC_ANALYTICS_ENABLED || !VC_ANALYTICS_CAPTURE_INTERACTIONS) {
            return;
        }
        const socketData = socket.getUserData();
        const type = interactionTypeForSourceEvent(eventType);
        const username = normalizeInteractionUsername(socketData.username ?? "");
        if (!type || !socketData.userUuid || !username) {
            return;
        }
        this.enqueue({
            eventId: randomUUID(),
            eventType: type,
            eventCategory: CAMPUS_INTERACTION_CATEGORY[type],
            actorUserUuid: socketData.userUuid,
            actorUsername: username,
            actorDisplayName: socketData.name,
            roomId: socketData.roomId,
            roomName: socketData.roomName,
            world: socketData.world,
            campusMapId: socketData.campusMapId,
            mapSlug: socketData.mapSlug,
            cursusId: socketData.cursusId,
            cursusSessionId: socketData.cursusSessionId,
            position: { x: socketData.position.x, y: socketData.position.y },
            metadata: this.sanitizer.sanitizeMetadata({
                sourceEvent: eventType,
                ...metadata,
            }),
            occurredAt: new Date(),
        });
    }

    public captureMovementIfSampled(socket: Socket): void {
        if (!VC_ANALYTICS_CAPTURE_MOVEMENT) {
            return;
        }
        const socketData = socket.getUserData();
        const now = new Date();
        const lastAt = socketData.lastAnalyticsMovementAt;
        const last = socketData.lastAnalyticsMovementPosition;
        const current = { x: socketData.position.x, y: socketData.position.y };
        const elapsedEnough =
            !lastAt || now.getTime() - lastAt.getTime() >= VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS * 1000;
        const distanceEnough =
            !last || Math.hypot(current.x - last.x, current.y - last.y) >= VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD;

        socketData.lastKnownPosition = current;
        if (!elapsedEnough && !distanceEnough) {
            return;
        }

        socketData.lastAnalyticsMovementAt = now;
        socketData.lastAnalyticsMovementPosition = current;
        this.captureInteractionFromSocket(socket, "user_moved_sampled");
    }

    public async flush(): Promise<void> {
        if (this.queue.length === 0) {
            return;
        }
        const events = this.queue.splice(0, VC_ANALYTICS_BATCH_SIZE);
        try {
            await analyticsRepository.addInteractionEvents(events);
            if (this.droppedEvents > 0) {
                console.warn(`1122 analytics: dropped ${this.droppedEvents} events because the queue was full`);
                this.droppedEvents = 0;
            }
        } catch (error) {
            console.warn("1122 analytics: failed to persist interaction batch", error);
            this.queue.unshift(...events);
        }
    }

    private enqueue(event: CampusInteractionEvent): void {
        if (this.queue.length >= VC_ANALYTICS_MAX_QUEUE_SIZE) {
            this.droppedEvents += 1;
            return;
        }
        this.queue.push(event);
        if (!this.flushTimer) {
            this.flushTimer = setInterval(() => {
                this.detach(this.flush());
            }, VC_ANALYTICS_FLUSH_INTERVAL_MS);
            this.flushTimer.unref();
        }
        if (this.queue.length >= VC_ANALYTICS_BATCH_SIZE) {
            this.detach(this.flush());
        }
    }

    private detach(promise: Promise<void>): void {
        promise.catch((error: unknown) => {
            console.warn("1122 analytics: failed to flush interaction queue", error);
        });
    }
}

export const interactionCaptureService = new InteractionCaptureService();
