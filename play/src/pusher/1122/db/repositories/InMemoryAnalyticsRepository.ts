import type {
    CampusAdminAuditLog,
    CampusAttendanceSession,
    CampusDailyAttendance,
    CampusDashboardSummary,
    CampusInteractionEvent,
    CampusKnownUser,
    CampusTagDefinition,
    CampusUserTag,
} from "../../analytics/AnalyticsTypes";
import type {
    AnalyticsRepository,
    CampusAttendanceFilter,
    CampusInteractionFilter,
    CampusUserFilter,
} from "../../analytics/AnalyticsRepository";
import { PREDEFINED_1122_TAGS } from "../../tags/TagDefinitions";

export class InMemoryAnalyticsRepository implements AnalyticsRepository {
    private readonly users = new Map<string, CampusKnownUser>();
    private readonly sessions = new Map<string, CampusAttendanceSession>();
    private readonly tags: CampusUserTag[] = [];
    private readonly interactions: CampusInteractionEvent[] = [];
    private readonly auditLogs: CampusAdminAuditLog[] = [];
    private readonly tagDefinitions = new Map<
        string,
        Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">
    >();

    public constructor() {
        for (const tag of PREDEFINED_1122_TAGS) {
            this.tagDefinitions.set(tag.slug, tag);
        }
    }

    public upsertUser(user: CampusKnownUser): Promise<void> {
        const existing = this.users.get(user.userUuid);
        this.users.set(user.userUuid, {
            ...existing,
            ...user,
            firstSeenAt: existing?.firstSeenAt ?? user.firstSeenAt,
        });
        return Promise.resolve();
    }

    public startSession(session: CampusAttendanceSession): Promise<void> {
        this.sessions.set(session.sessionId, session);
        return Promise.resolve();
    }

    public markSessionJoined(sessionId: string): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (session && session.joinStatus !== "closed") {
            session.joinStatus = "connected";
        }
        return Promise.resolve();
    }

    public heartbeatSession(sessionId: string, patch: Partial<CampusAttendanceSession>): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return Promise.resolve();
        }
        Object.assign(session, patch, { lastSeenAt: patch.lastSeenAt ?? new Date() });
        return Promise.resolve();
    }

    public closeSession(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session || session.endedAt) {
            return Promise.resolve();
        }
        session.endedAt = endedAt;
        session.closeReason = reason;
        session.durationSeconds = Math.max(0, Math.floor((endedAt.getTime() - session.startedAt.getTime()) / 1000));
        session.joinStatus = "closed";
        session.lastSeenAt = endedAt;
        return this.upsertUser({
            userUuid: session.userUuid,
            email: session.email,
            displayName: session.displayName,
            firstSeenAt: session.startedAt,
            lastSeenAt: endedAt,
            lastRoomId: session.roomId,
            lastWorld: session.world,
            lastIpHash: session.ipHash,
            lastUserAgentHash: session.userAgentHash,
            source: "pusher",
        });
    }

    public markSessionFailed(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session || session.endedAt) {
            return Promise.resolve();
        }
        session.joinStatus = "failed";
        return this.closeSession(sessionId, reason, endedAt);
    }

    public getLiveSessions(): Promise<CampusAttendanceSession[]> {
        return Promise.resolve(Array.from(this.sessions.values()).filter((session) => !session.endedAt));
    }

    public listSessions(filter: CampusAttendanceFilter): Promise<CampusAttendanceSession[]> {
        return Promise.resolve(this.filterSessions(filter).slice(filter.offset, filter.offset + filter.limit));
    }

    public listDailyAttendance(filter: CampusAttendanceFilter): Promise<CampusDailyAttendance[]> {
        const grouped = new Map<string, CampusDailyAttendance>();
        for (const session of this.filterSessions({ ...filter, activeOnly: false })) {
            if (session.durationSeconds === undefined) {
                continue;
            }
            const date = session.startedAt.toISOString().slice(0, 10);
            const key = `${date}:${session.userUuid}:${session.world}:${session.roomId}`;
            const existing = grouped.get(key);
            if (!existing) {
                grouped.set(key, {
                    date,
                    userUuid: session.userUuid,
                    email: session.email,
                    displayName: session.displayName,
                    world: session.world,
                    roomId: session.roomId,
                    sessionsCount: 1,
                    totalDurationSeconds: session.durationSeconds,
                    firstJoinAt: session.startedAt,
                    lastLeaveAt: session.endedAt,
                    activeMinutes: Math.ceil(session.durationSeconds / 60),
                });
            } else {
                existing.sessionsCount += 1;
                existing.totalDurationSeconds += session.durationSeconds;
                existing.activeMinutes = Math.ceil(existing.totalDurationSeconds / 60);
                if (session.startedAt < existing.firstJoinAt) existing.firstJoinAt = session.startedAt;
                if (session.endedAt && (!existing.lastLeaveAt || session.endedAt > existing.lastLeaveAt)) {
                    existing.lastLeaveAt = session.endedAt;
                }
            }
        }
        return Promise.resolve(Array.from(grouped.values()).slice(filter.offset, filter.offset + filter.limit));
    }

    public assignTag(tag: CampusUserTag): Promise<void> {
        const active = this.tags.find(
            (entry) => entry.userUuid === tag.userUuid && entry.tag === tag.tag && entry.isActive
        );
        if (active) {
            return Promise.resolve();
        }
        this.tags.push(tag);
        return Promise.resolve();
    }

    public revokeTag(userUuid: string, tag: string, revokedBy?: string): Promise<void> {
        const active = this.tags.find((entry) => entry.userUuid === userUuid && entry.tag === tag && entry.isActive);
        if (!active) {
            return Promise.resolve();
        }
        active.isActive = false;
        active.revokedBy = revokedBy;
        active.revokedAt = new Date();
        return Promise.resolve();
    }

    public getActiveTags(userUuid: string): Promise<string[]> {
        return Promise.resolve(
            this.tags.filter((tag) => tag.userUuid === userUuid && tag.isActive).map((tag) => tag.tag)
        );
    }

    public listTagDefinitions(): Promise<CampusTagDefinition[]> {
        const onlineUsers = new Set(
            Array.from(this.sessions.values())
                .filter((session) => !session.endedAt)
                .map((session) => session.userUuid)
        );
        return Promise.resolve(
            Array.from(this.tagDefinitions.values())
                .map((tag) => {
                    const assignedUsers = new Set(
                        this.tags
                            .filter((entry) => entry.tag === tag.slug && entry.isActive)
                            .map((entry) => entry.userUuid)
                    );
                    return {
                        ...tag,
                        usageCount: assignedUsers.size,
                        assignedUsersCount: assignedUsers.size,
                        onlineUsersCount: Array.from(assignedUsers).filter((userUuid) => onlineUsers.has(userUuid))
                            .length,
                    };
                })
                .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label))
        );
    }

    public getTagDefinition(slug: string): Promise<CampusTagDefinition | undefined> {
        return this.listTagDefinitions().then((tags) => tags.find((tag) => tag.slug === slug));
    }

    public upsertTagDefinition(
        tag: Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">
    ): Promise<void> {
        this.tagDefinitions.set(tag.slug, tag);
        return Promise.resolve();
    }

    public deleteTagDefinition(slug: string): Promise<void> {
        this.tagDefinitions.delete(slug);
        return Promise.resolve();
    }

    public seedTagDefinitions(
        tags: Array<Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">>
    ): Promise<void> {
        for (const tag of tags) {
            const existing = this.tagDefinitions.get(tag.slug);
            this.tagDefinitions.set(tag.slug, { ...existing, ...tag });
        }
        return Promise.resolve();
    }

    public async listUsers(filter: CampusUserFilter): Promise<CampusKnownUser[]> {
        const search = filter.search?.toLowerCase();
        const liveUserUuids = new Set((await this.getLiveSessions()).map((session) => session.userUuid));
        const users = Array.from(this.users.values()).filter((user) => {
            if (search && !`${user.userUuid} ${user.email ?? ""} ${user.displayName}`.toLowerCase().includes(search))
                return false;
            if (filter.onlineOnly && !liveUserUuids.has(user.userUuid)) return false;
            if (
                filter.staffOnly &&
                !this.tags.some((tag) => tag.userUuid === user.userUuid && tag.tag === "staff" && tag.isActive)
            )
                return false;
            if (
                filter.tag &&
                !this.tags.some((tag) => tag.userUuid === user.userUuid && tag.tag === filter.tag && tag.isActive)
            )
                return false;
            return true;
        });
        return users.slice(filter.offset, filter.offset + filter.limit).map((user) => ({
            ...user,
            tags: this.tags.filter((tag) => tag.userUuid === user.userUuid && tag.isActive).map((tag) => tag.tag),
        }));
    }

    public getUser(userUuid: string): Promise<CampusKnownUser | undefined> {
        const user = this.users.get(userUuid);
        return Promise.resolve(
            user
                ? {
                      ...user,
                      tags: this.tags.filter((tag) => tag.userUuid === userUuid && tag.isActive).map((tag) => tag.tag),
                  }
                : undefined
        );
    }

    public addInteractionEvents(events: CampusInteractionEvent[]): Promise<void> {
        this.interactions.push(...events);
        return Promise.resolve();
    }

    public listInteractionEvents(filter: CampusInteractionFilter): Promise<CampusInteractionEvent[]> {
        return Promise.resolve(
            this.interactions
                .filter((event) => this.matchesInteractionFilter(event, filter))
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public addAuditLog(log: CampusAdminAuditLog): Promise<void> {
        this.auditLogs.push(log);
        return Promise.resolve();
    }

    public listAuditLogs(filter: { limit: number; offset: number }): Promise<CampusAdminAuditLog[]> {
        return Promise.resolve(this.auditLogs.slice(filter.offset, filter.offset + filter.limit));
    }

    public async getDashboardSummary(filter: {
        from?: Date;
        to?: Date;
        world?: string;
        roomId?: string;
    }): Promise<CampusDashboardSummary> {
        const sessions = this.filterSessions({ ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const live = await this.getLiveSessions();
        const today = new Date().toISOString().slice(0, 10);
        const closed = sessions.filter((session) => session.durationSeconds);
        const totalDurationSeconds = closed.reduce((sum, session) => sum + (session.durationSeconds ?? 0), 0);
        const topRoomsMap = new Map<
            string,
            { roomId: string; world: string; sessions: number; durationSeconds: number }
        >();
        for (const session of closed) {
            const key = `${session.world}:${session.roomId}`;
            const room = topRoomsMap.get(key) ?? {
                roomId: session.roomId,
                world: session.world,
                sessions: 0,
                durationSeconds: 0,
            };
            room.sessions += 1;
            room.durationSeconds += session.durationSeconds ?? 0;
            topRoomsMap.set(key, room);
        }
        const interactionCounts = new Map<string, number>();
        for (const event of this.interactions.filter((event) =>
            this.matchesInteractionFilter(event, { ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 })
        )) {
            interactionCounts.set(event.eventType, (interactionCounts.get(event.eventType) ?? 0) + 1);
        }

        return {
            activeUsers: new Set(live.map((session) => session.userUuid)).size,
            activeSessions: live.length,
            usersToday: new Set(
                sessions
                    .filter((session) => session.startedAt.toISOString().startsWith(today))
                    .map((session) => session.userUuid)
            ).size,
            sessionsToday: sessions.filter((session) => session.startedAt.toISOString().startsWith(today)).length,
            averageSessionMinutes: closed.length === 0 ? 0 : Math.round(totalDurationSeconds / closed.length / 60),
            totalAttendanceHours: Math.round((totalDurationSeconds / 3600) * 100) / 100,
            usersWithTags: new Set(this.tags.filter((tag) => tag.isActive).map((tag) => tag.userUuid)).size,
            topRooms: Array.from(topRoomsMap.values())
                .sort((a, b) => b.durationSeconds - a.durationSeconds)
                .slice(0, 10),
            topInteractions: Array.from(interactionCounts.entries())
                .map(([eventType, count]) => ({ eventType, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 10),
            staffOnline: live.filter((session) => session.tags.includes("staff")).length,
        };
    }

    private filterSessions(filter: Partial<CampusAttendanceFilter>): CampusAttendanceSession[] {
        return Array.from(this.sessions.values()).filter((session) => {
            if (filter.from && session.startedAt < filter.from) return false;
            if (filter.to && session.startedAt > filter.to) return false;
            if (filter.userUuid && session.userUuid !== filter.userUuid) return false;
            if (filter.roomId && session.roomId !== filter.roomId) return false;
            if (filter.world && session.world !== filter.world) return false;
            if (filter.activeOnly && session.endedAt) return false;
            return true;
        });
    }

    private matchesInteractionFilter(event: CampusInteractionEvent, filter: Partial<CampusInteractionFilter>): boolean {
        if (filter.from && event.occurredAt < filter.from) return false;
        if (filter.to && event.occurredAt > filter.to) return false;
        if (filter.eventCategory && event.eventCategory !== filter.eventCategory) return false;
        if (filter.eventType && event.eventType !== filter.eventType) return false;
        if (filter.actorUserUuid && event.actorUserUuid !== filter.actorUserUuid) return false;
        if (filter.targetUserUuid && event.targetUserUuid !== filter.targetUserUuid) return false;
        if (filter.roomId && event.roomId !== filter.roomId) return false;
        if (filter.world && event.world !== filter.world) return false;
        return true;
    }
}
