import type {
    CampusAdminAuditLog,
    CampusAttendanceSession,
    AttendanceDashboard,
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
    UserDailyInteractionReport,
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
    addLocalDays,
    aggregateDailyAttendance,
    aggregateGatewayAttendance,
    affectedLocalDates,
    localDateStartUtc,
    localDateString,
    mergeIntervals,
    splitIntervalByLocalDate,
} from "../../analytics/AttendanceAggregation";
import { PREDEFINED_1122_TAGS } from "../../tags/TagDefinitions";
import { normalizeInteractionUsername } from "../../analytics/InteractionTypes";

const IN_MEMORY_REPORT_TIMEZONE = process.env.VC_REPORT_TIMEZONE || "Asia/Dubai";

export class InMemoryAnalyticsRepository implements AnalyticsRepository {
    private readonly users = new Map<string, CampusKnownUser>();
    private readonly sessions = new Map<string, CampusAttendanceSession>();
    private readonly tags: CampusUserTag[] = [];
    private readonly interactions: CampusInteractionEvent[] = [];
    private readonly auditLogs: CampusAdminAuditLog[] = [];
    private readonly hourlyAggregates = new Map<string, CampusHourlyActivityAggregate>();
    private readonly learnerDailyEngagement = new Map<string, LearnerDailyEngagement>();
    private readonly learnerRiskSnapshots = new Map<string, LearnerRiskSnapshot>();
    private readonly dashboardSettings = new Map<string, DashboardSetting>();
    private readonly interventions = new Map<string, LearnerIntervention>();
    private readonly assignedLearners = new Map<string, AssignedLearnerRosterEntry>();
    private readonly gatewayAttendanceOutbox = new Map<
        string,
        { id: number; record: GatewayAttendanceDailyRecord; attempts: number; nextAttemptAt: Date; processing: boolean }
    >();
    private readonly gatewayAttendanceSnapshot = new Map<string, GatewayAttendanceDailyRecord>();
    private gatewayAttendanceSequence = 1;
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
        if (session && session.joinStatus !== "closed" && session.joinStatus !== "expired") {
            session.joinStatus = "connected";
            session.connectedAt = session.connectedAt ?? new Date();
            session.lastHeartbeatAt = session.connectedAt;
        }
        return Promise.resolve();
    }

    public async heartbeatSession(sessionId: string, patch: Partial<CampusAttendanceSession>): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return;
        }
        Object.assign(session, patch, { lastSeenAt: patch.lastSeenAt ?? new Date() });
        if (session.joinStatus === "connected") {
            await this.recalculateUserDates(
                session.userUuid,
                affectedLocalDates(
                    session.connectedAt ?? session.startedAt,
                    session.lastSeenAt,
                    IN_MEMORY_REPORT_TIMEZONE
                ),
                IN_MEMORY_REPORT_TIMEZONE
            );
        }
    }

    public async closeSession(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session || session.endedAt) {
            return;
        }
        session.endedAt = endedAt;
        session.closeReason = reason;
        session.durationSeconds = Math.max(
            0,
            Math.floor((endedAt.getTime() - (session.connectedAt ?? session.startedAt).getTime()) / 1000)
        );
        session.joinStatus = "closed";
        session.lastSeenAt = endedAt;
        await this.upsertUser({
            userUuid: session.userUuid,
            username: session.username,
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
        await this.recalculateUserDates(
            session.userUuid,
            affectedLocalDates(session.connectedAt ?? session.startedAt, endedAt, IN_MEMORY_REPORT_TIMEZONE),
            IN_MEMORY_REPORT_TIMEZONE
        );
    }

    public async markSessionFailed(sessionId: string, reason: string, endedAt: Date): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session || session.endedAt) {
            return;
        }
        session.endedAt = endedAt;
        session.closeReason = reason;
        session.durationSeconds = 0;
        session.joinStatus = "failed";
        session.lastSeenAt = endedAt;
        await this.recalculateUserDates(
            session.userUuid,
            affectedLocalDates(session.connectedAt ?? session.startedAt, endedAt, IN_MEMORY_REPORT_TIMEZONE),
            IN_MEMORY_REPORT_TIMEZONE
        );
    }

    public getLiveSessions(): Promise<CampusAttendanceSession[]> {
        return Promise.resolve(Array.from(this.sessions.values()).filter((session) => !session.endedAt));
    }

    public listSessions(filter: CampusAttendanceFilter): Promise<CampusAttendanceSession[]> {
        return Promise.resolve(this.filterSessions(filter).slice(filter.offset, filter.offset + filter.limit));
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

    public listDailyAttendance(filter: CampusAttendanceFilter): Promise<CampusDailyAttendance[]> {
        const timezone = filter.timezone ?? "Asia/Dubai";
        const search = filter.search?.toLowerCase();
        return Promise.resolve(
            aggregateDailyAttendance(this.filterSessions({ ...filter, activeOnly: false }), timezone)
                .filter((row) => {
                    if (!search) return true;
                    return `${row.userUuid} ${row.username ?? ""} ${row.email ?? ""} ${row.displayName ?? ""}`
                        .toLowerCase()
                        .includes(search);
                })
                .slice(filter.offset, filter.offset + filter.limit)
        );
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

    public recalculateUserDates(userUuid: string, dates: string[], timezone: string): Promise<void> {
        const requestedDates = new Set(dates);
        const rows = aggregateGatewayAttendance(
            Array.from(this.sessions.values()).filter((session) => session.userUuid === userUuid),
            timezone
        ).filter((row) => requestedDates.has(row.attendanceDate));
        const currentKeys = new Set(rows.map((row) => this.gatewayAttendanceKey(row)));
        const corrections = Array.from(this.gatewayAttendanceSnapshot.values())
            .filter(
                (record) =>
                    record.oauthUserId === userUuid &&
                    record.timezone === timezone &&
                    requestedDates.has(record.attendanceDate) &&
                    !currentKeys.has(this.gatewayAttendanceKey(record)) &&
                    record.uniqueConnectedSeconds > 0
            )
            .map((record) => ({
                ...record,
                campusMapIds: [],
                uniqueConnectedSeconds: 0,
                sessionCount: 0,
                firstConnectedAt: undefined,
                lastDisconnectedAt: undefined,
                sourceUpdatedAt: new Date(),
            }));
        return this.enqueueGatewayAttendance([...rows, ...corrections]);
    }

    public enqueueGatewayAttendance(records: GatewayAttendanceDailyRecord[]): Promise<void> {
        for (const record of records) {
            const key = this.gatewayAttendanceKey(record);
            const existing = this.gatewayAttendanceOutbox.get(key);
            this.gatewayAttendanceSnapshot.set(key, record);
            this.gatewayAttendanceOutbox.set(key, {
                id: existing?.id ?? this.gatewayAttendanceSequence++,
                record,
                attempts: 0,
                nextAttemptAt: new Date(),
                processing: false,
            });
        }
        return Promise.resolve();
    }

    private gatewayAttendanceKey(record: GatewayAttendanceDailyRecord): string {
        return `${record.username.trim().toLowerCase()}:${record.cursusSessionId}:${record.attendanceDate}:${
            record.timezone
        }`;
    }

    public claimGatewayAttendance(limit: number, now: Date): Promise<GatewayAttendanceOutboxItem[]> {
        const items = Array.from(this.gatewayAttendanceOutbox.values())
            .filter((item) => !item.processing && item.nextAttemptAt <= now)
            .sort((a, b) => a.id - b.id)
            .slice(0, limit);
        for (const item of items) {
            item.processing = true;
            item.attempts += 1;
        }
        return Promise.resolve(items.map((item) => ({ id: item.id, record: item.record, attempts: item.attempts })));
    }

    public markGatewayAttendanceDelivered(items: GatewayAttendanceOutboxItem[], _deliveredAt: Date): Promise<void> {
        const delivered = new Map(items.map((item) => [item.id, item.record.sourceUpdatedAt.toISOString()]));
        for (const [key, item] of this.gatewayAttendanceOutbox.entries()) {
            if (delivered.get(item.id) === item.record.sourceUpdatedAt.toISOString()) {
                this.gatewayAttendanceOutbox.delete(key);
            }
        }
        return Promise.resolve();
    }

    public markGatewayAttendanceFailed(
        items: GatewayAttendanceOutboxItem[],
        _error: string,
        retryAt: Date
    ): Promise<void> {
        const failed = new Map(items.map((item) => [item.id, item.record.sourceUpdatedAt.toISOString()]));
        for (const item of this.gatewayAttendanceOutbox.values()) {
            if (failed.get(item.id) !== item.record.sourceUpdatedAt.toISOString()) continue;
            if (item.attempts >= 10) {
                item.processing = true;
                continue;
            }
            item.processing = false;
            item.nextAttemptAt = retryAt;
        }
        return Promise.resolve();
    }

    public async listUserAttendanceSummaries(
        filter: CampusAttendanceFilter
    ): Promise<{ items: UserAttendanceSummary[]; total: number }> {
        const daily = await this.listDailyAttendance({
            ...filter,
            limit: Number.MAX_SAFE_INTEGER,
            offset: 0,
            timezone: filter.timezone ?? "Asia/Dubai",
        });
        const liveUserUuids = new Set((await this.getLiveSessions()).map((session) => session.userUuid));
        const grouped = new Map<string, UserAttendanceSummary>();

        for (const row of daily) {
            if (filter.minimumHours && row.totalDurationSeconds < filter.minimumHours * 3600) {
                continue;
            }
            const existing = grouped.get(row.userUuid) ?? {
                userUuid: row.userUuid,
                username: row.username ?? row.userUuid,
                email: row.email,
                displayName: row.displayName,
                daysAttended: 0,
                totalConnectedSeconds: 0,
                averageDailySeconds: 0,
                firstAttendanceAt: row.firstJoinAt,
                lastAttendanceAt: row.lastLeaveAt,
                currentlyOnline: liveUserUuids.has(row.userUuid),
            };
            existing.daysAttended += 1;
            existing.totalConnectedSeconds += row.totalDurationSeconds;
            existing.averageDailySeconds = Math.round(existing.totalConnectedSeconds / existing.daysAttended);
            if (!existing.firstAttendanceAt || row.firstJoinAt < existing.firstAttendanceAt)
                existing.firstAttendanceAt = row.firstJoinAt;
            if (row.lastLeaveAt && (!existing.lastAttendanceAt || row.lastLeaveAt > existing.lastAttendanceAt)) {
                existing.lastAttendanceAt = row.lastLeaveAt;
            }
            grouped.set(row.userUuid, existing);
        }

        let items = Array.from(grouped.values());
        if (filter.search) {
            const search = filter.search.toLowerCase();
            items = items.filter((item) =>
                `${item.userUuid} ${item.username} ${item.email ?? ""} ${item.displayName ?? ""}`
                    .toLowerCase()
                    .includes(search)
            );
        }
        if (filter.username) {
            items = items.filter((item) => item.username.toLowerCase() === filter.username?.toLowerCase());
        }
        if (filter.onlineOnly) {
            items = items.filter((item) => item.currentlyOnline);
        }
        items.sort((a, b) => b.totalConnectedSeconds - a.totalConnectedSeconds || a.username.localeCompare(b.username));
        return { items: items.slice(filter.offset, filter.offset + filter.limit), total: items.length };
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
        const user = (await this.getUser(input.userUuid)) ?? {
            userUuid: input.userUuid,
            username: input.userUuid,
            displayName: input.userUuid,
            firstSeenAt: new Date(),
            lastSeenAt: new Date(),
            source: "unknown",
        };
        const from = localDateStartUtc(`${input.month}-01`, input.timezone);
        const to = localDateStartUtc(addMonth(input.month), input.timezone);
        const sessions = this.filterSessions({
            userUuid: input.userUuid,
            from,
            to,
            campusMapId: input.campusMapId,
            mapSlug: input.mapSlug,
            cursusId: input.cursusId,
            cursusSessionId: input.cursusSessionId,
        });
        const daily = aggregateDailyAttendance(sessions, input.timezone);
        const days = daily.map((row) => ({
            date: row.date,
            connectedSeconds: row.totalDurationSeconds,
            hours: Math.round((row.totalDurationSeconds / 3600) * 100) / 100,
            sessionCount: row.sessionsCount,
            firstConnectedAt: row.firstJoinAt,
            lastDisconnectedAt: row.lastLeaveAt,
            maps: this.mapBreakdown(sessions, row.date, input.timezone),
        }));
        const totalConnectedSeconds = days.reduce((sum, day) => sum + day.connectedSeconds, 0);
        return {
            user: {
                userUuid: user.userUuid,
                username: user.username,
                email: user.email,
                displayName: user.displayName,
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
        const end = localDateStartUtc(addLocalDays(input.date, 1), input.timezone);
        const sessions = this.filterSessions({
            userUuid: input.userUuid,
            campusMapId: input.campusMapId,
            mapSlug: input.mapSlug,
            cursusId: input.cursusId,
            cursusSessionId: input.cursusSessionId,
        }).filter((session) => sessionOverlaps(session, start, end));
        const parts = sessions.flatMap((session) => {
            const intervalStart = session.connectedAt ?? session.startedAt;
            const intervalEnd = session.endedAt ?? session.lastHeartbeatAt ?? new Date();
            return splitIntervalByLocalDate(intervalStart, intervalEnd, input.timezone)
                .filter((part) => part.date === input.date)
                .map((part) => ({ start: part.start, end: part.end }));
        });
        const intervals = mergeIntervals(parts).map((interval) => ({
            ...interval,
            connectedSeconds: Math.floor((interval.end.getTime() - interval.start.getTime()) / 1000),
        }));
        const identity = sessions[0];
        const dayInteractions = this.interactions.filter(
            (event) =>
                event.actorUserUuid === input.userUuid &&
                event.occurredAt >= start &&
                event.occurredAt < end &&
                this.interactionMatchesAttendanceFilter(event, input)
        );
        const interactionBreakdown = new Map<string, { eventType: string; eventCategory: string; count: number }>();
        for (const event of dayInteractions) {
            const row = interactionBreakdown.get(event.eventType) ?? {
                eventType: event.eventType,
                eventCategory: event.eventCategory,
                count: 0,
            };
            row.count += 1;
            interactionBreakdown.set(event.eventType, row);
        }
        return {
            date: input.date,
            timezone: input.timezone,
            userUuid: input.userUuid,
            username: identity?.username ?? input.userUuid,
            connectedSeconds: intervals.reduce((sum, interval) => sum + interval.connectedSeconds, 0),
            intervals,
            sessions,
            maps: this.mapBreakdown(sessions, input.date, input.timezone),
            cursusSessions: this.cursusSessionBreakdown(sessions, input.date, input.timezone),
            interactionCount: dayInteractions.length,
            interactionBreakdown: [...interactionBreakdown.values()],
            uniquePeerCount: new Set(dayInteractions.flatMap((event) => event.targetUserUuid ?? [])).size,
            hasOpenSession: sessions.some((session) => !session.endedAt),
        };
    }

    public async getAttendanceDashboard(filter: CampusAttendanceFilter): Promise<AttendanceDashboard> {
        const summaries = await this.listUserAttendanceSummaries({
            ...filter,
            limit: Number.MAX_SAFE_INTEGER,
            offset: 0,
        });
        const daily = await this.listDailyAttendance({ ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const totalSeconds = daily.reduce((sum, row) => sum + row.totalDurationSeconds, 0);
        const byUserSeconds = summaries.items.map((item) => item.totalConnectedSeconds).sort((a, b) => a - b);
        const medianSeconds = byUserSeconds.length ? byUserSeconds[Math.floor(byUserSeconds.length / 2)] : 0;
        const interactions = this.interactions.filter(
            (event) =>
                this.matchesInteractionFilter(event, filter) && this.interactionMatchesAttendanceFilter(event, filter)
        );
        const interactionsByDate = interactions.reduce((map, event) => {
            const date = event.occurredAt.toISOString().slice(0, 10);
            map.set(date, (map.get(date) ?? 0) + 1);
            return map;
        }, new Map<string, number>());
        const dailyTrend = Array.from(
            daily.reduce((map, row) => {
                const entry = map.get(row.date) ?? {
                    date: row.date,
                    uniqueAttendees: 0,
                    connectedSeconds: 0,
                    sessions: 0,
                    interactions: 0,
                };
                entry.uniqueAttendees += 1;
                entry.connectedSeconds += row.totalDurationSeconds;
                entry.sessions += row.sessionsCount;
                entry.interactions = interactionsByDate.get(row.date) ?? 0;
                map.set(row.date, entry);
                return map;
            }, new Map<string, { date: string; uniqueAttendees: number; connectedSeconds: number; sessions: number; interactions: number }>())
        ).map(([, value]) => value);
        const filteredSessions = this.filterSessions({ ...filter, activeOnly: false });
        return {
            uniqueAttendees: summaries.total,
            connectedHours: Math.round((totalSeconds / 3600) * 100) / 100,
            activeUsersNow: new Set(
                this.filterSessions({ ...filter, activeOnly: true }).map((session) => session.userUuid)
            ).size,
            attendanceDays: daily.length,
            averageHoursPerAttendee: summaries.total
                ? Math.round((totalSeconds / summaries.total / 3600) * 100) / 100
                : 0,
            medianHoursPerAttendee: Math.round((medianSeconds / 3600) * 100) / 100,
            peakConcurrentUsers: peakConcurrentUsers(filteredSessions),
            totalSessions: daily.reduce((sum, row) => sum + row.sessionsCount, 0),
            totalInteractions: interactions.length,
            dailyTrend,
            maps: await this.getAttendanceByMap(filter),
            cursusSessions: await this.getAttendanceByCursusSession(filter),
            topUsers: summaries.items.slice(0, 10),
            activityTimeline: Array.from(
                interactions.reduce((map, event) => {
                    const occurredAt = new Date(event.occurredAt);
                    occurredAt.setUTCMinutes(0, 0, 0);
                    const key = `${occurredAt.toISOString()}:${event.eventType}`;
                    const entry = map.get(key) ?? { occurredAt, eventType: event.eventType, count: 0 };
                    entry.count += 1;
                    map.set(key, entry);
                    return map;
                }, new Map<string, { occurredAt: Date; eventType: string; count: number }>())
            )
                .map(([, entry]) => entry)
                .sort(
                    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.eventType.localeCompare(b.eventType)
                ),
        };
    }

    public async getAttendanceByMap(filter: CampusAttendanceFilter): Promise<MapAttendanceSummary[]> {
        return this.dimensionSummary(filter, "map") as Promise<MapAttendanceSummary[]>;
    }

    public async getAttendanceByCursusSession(
        filter: CampusAttendanceFilter
    ): Promise<CursusSessionAttendanceSummary[]> {
        return this.dimensionSummary(filter, "cursus") as Promise<CursusSessionAttendanceSummary[]>;
    }

    public async finalizeStaleSessions(now: Date): Promise<number> {
        let count = 0;
        const affected = new Map<string, Set<string>>();
        for (const session of this.sessions.values()) {
            if (session.endedAt || !session.lastHeartbeatAt) continue;
            const staleEnd = new Date(session.lastHeartbeatAt.getTime() + 180_000);
            if (staleEnd <= now) {
                session.endedAt = session.lastHeartbeatAt;
                session.closeReason = "stale_heartbeat";
                session.durationSeconds = Math.max(
                    0,
                    Math.floor(
                        (session.lastHeartbeatAt.getTime() - (session.connectedAt ?? session.startedAt).getTime()) /
                            1000
                    )
                );
                session.joinStatus = "expired";
                session.lastSeenAt = session.lastHeartbeatAt;
                const dates = affectedLocalDates(
                    session.connectedAt ?? session.startedAt,
                    session.lastHeartbeatAt,
                    IN_MEMORY_REPORT_TIMEZONE
                );
                const userDates = affected.get(session.userUuid) ?? new Set<string>();
                dates.forEach((date) => userDates.add(date));
                affected.set(session.userUuid, userDates);
                count += 1;
            }
        }
        for (const [userUuid, dates] of affected.entries()) {
            await this.recalculateUserDates(userUuid, Array.from(dates), IN_MEMORY_REPORT_TIMEZONE);
        }
        return count;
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
            if (
                search &&
                !`${user.userUuid} ${user.username} ${user.email ?? ""} ${user.displayName}`
                    .toLowerCase()
                    .includes(search)
            )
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
        this.interactions.push(
            ...events.map((event) => {
                const actor = event.actorUserUuid ? this.users.get(event.actorUserUuid) : undefined;
                const target = event.targetUserUuid ? this.users.get(event.targetUserUuid) : undefined;
                return {
                    ...event,
                    actorUsername: event.actorUsername ?? actor?.username,
                    targetUsername: event.targetUsername ?? target?.username,
                };
            })
        );
        return Promise.resolve();
    }

    public listInteractionEvents(filter: CampusInteractionFilter): Promise<CampusInteractionEvent[]> {
        return Promise.resolve(
            this.interactions
                .filter((event) => this.matchesInteractionFilter(event, filter))
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public listUserDailyInteractionReports(
        filter: CampusInteractionFilter
    ): Promise<{ items: UserDailyInteractionReport[]; total: number }> {
        const timezone = filter.timezone ?? "UTC";
        const groups = new Map<string, CampusInteractionEvent[]>();
        for (const event of this.interactions) {
            if (!this.matchesInteractionFilter(event, filter) || !event.actorUserUuid) continue;
            if (!this.interactionMatchesAttendanceFilter(event, filter)) continue;
            const username = event.actorUsername ?? this.users.get(event.actorUserUuid)?.username;
            if (!username) continue;
            const date = localDateString(event.occurredAt, timezone);
            if (filter.dateFrom && date < filter.dateFrom) continue;
            if (filter.dateTo && date > filter.dateTo) continue;
            const normalized = normalizeInteractionUsername(username);
            if (filter.actorUsername && normalized !== normalizeInteractionUsername(filter.actorUsername)) continue;
            const key = `${date}\u0000${normalized}\u0000${event.actorUserUuid}`;
            groups.set(key, [...(groups.get(key) ?? []), { ...event, actorUsername: normalized }]);
        }
        const rows = Array.from(groups.entries())
            .map(([key, events]) => this.toDailyInteractionReport(key, events, timezone))
            .sort((a, b) => b.date.localeCompare(a.date) || a.username.localeCompare(b.username));
        return Promise.resolve({
            items: rows.slice(filter.offset, filter.offset + filter.limit),
            total: rows.length,
        });
    }

    public async getUserDailyInteractionReport(input: {
        username: string;
        date: string;
        timezone: string;
        cursusSessionId?: number;
        campusMapId?: number;
    }): Promise<UserDailyInteractionReport | undefined> {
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

    public async *streamUserDailyInteractionReports(
        filter: Omit<CampusInteractionFilter, "limit" | "offset">
    ): AsyncIterable<UserDailyInteractionReport> {
        let offset = 0;
        while (true) {
            const page = await this.listUserDailyInteractionReports({ ...filter, limit: 500, offset });
            for (const row of page.items) yield row;
            if (page.items.length < 500) return;
            offset += page.items.length;
        }
    }

    private toDailyInteractionReport(
        key: string,
        events: CampusInteractionEvent[],
        timezone: string
    ): UserDailyInteractionReport {
        const [date, username, userUuid] = key.split("\u0000");
        const categories = new Map<string, number>();
        const types = new Map<string, { eventCategory: string; count: number; targets: Set<string> }>();
        const peers = new Set<string>();
        for (const event of events) {
            categories.set(event.eventCategory, (categories.get(event.eventCategory) ?? 0) + 1);
            const type = types.get(event.eventType) ?? {
                eventCategory: event.eventCategory,
                count: 0,
                targets: new Set<string>(),
            };
            type.count += 1;
            if (event.targetUserUuid) {
                type.targets.add(event.targetUserUuid);
                peers.add(event.targetUserUuid);
            }
            types.set(event.eventType, type);
        }
        const ordered = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
        return {
            date,
            timezone,
            userUuid,
            username,
            displayName: this.users.get(userUuid)?.displayName ?? events[0]?.actorDisplayName,
            cursusSessionId: events[0]?.cursusSessionId,
            totalInteractions: events.length,
            categories: [...categories].map(([category, count]) => ({ category, count })),
            types: [...types].map(([eventType, value]) => ({
                eventType,
                eventCategory: value.eventCategory,
                count: value.count,
                uniqueTargetCount: value.targets.size,
            })),
            uniquePeerCount: peers.size,
            firstInteractionAt: ordered[0]?.occurredAt,
            lastInteractionAt: ordered.at(-1)?.occurredAt,
        };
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

    public upsertHourlyAggregate(row: CampusHourlyActivityAggregate): Promise<void> {
        this.hourlyAggregates.set(hourlyAggregateKey(row), row);
        return Promise.resolve();
    }

    public listHourlyActivity(filter: CampusAttendanceFilter): Promise<CampusHourlyActivityAggregate[]> {
        return Promise.resolve(
            Array.from(this.hourlyAggregates.values())
                .filter((row) => {
                    if (filter.from && row.bucketStart < filter.from) return false;
                    if (filter.to && row.bucketStart > filter.to) return false;
                    if (filter.timezone && row.timezone !== filter.timezone) return false;
                    if (filter.campusMapId && row.campusMapId !== filter.campusMapId) return false;
                    if (filter.mapSlug && row.mapSlug !== filter.mapSlug) return false;
                    if (filter.cursusId && row.cursusId !== filter.cursusId) return false;
                    if (filter.cursusSessionId && row.cursusSessionId !== filter.cursusSessionId) return false;
                    return true;
                })
                .sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime())
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public upsertLearnerDailyEngagement(row: LearnerDailyEngagement): Promise<void> {
        this.learnerDailyEngagement.set(`${row.attendanceDate}:${row.timezone}:${row.userUuid}`, {
            ...row,
            calculatedAt: row.calculatedAt ?? new Date(),
        });
        return Promise.resolve();
    }

    public listLearnerDailyEngagement(filter: CampusAttendanceFilter): Promise<LearnerDailyEngagement[]> {
        return Promise.resolve(
            Array.from(this.learnerDailyEngagement.values())
                .filter((row) => {
                    if (filter.from && row.attendanceDate < filter.from.toISOString().slice(0, 10)) return false;
                    if (filter.to && row.attendanceDate > filter.to.toISOString().slice(0, 10)) return false;
                    if (filter.timezone && row.timezone !== filter.timezone) return false;
                    if (filter.userUuid && row.userUuid !== filter.userUuid) return false;
                    if (filter.cursusId && row.cursusId !== filter.cursusId) return false;
                    if (filter.cursusSessionId && row.cursusSessionId !== filter.cursusSessionId) return false;
                    return true;
                })
                .sort(
                    (a, b) => b.attendanceDate.localeCompare(a.attendanceDate) || a.userUuid.localeCompare(b.userUuid)
                )
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public saveLearnerRiskSnapshot(snapshot: LearnerRiskSnapshot): Promise<void> {
        const key = [
            snapshot.calculatedForDate,
            snapshot.timezone,
            snapshot.userUuid,
            snapshot.cursusSessionId ?? "",
            snapshot.modelVersion,
        ].join(":");
        const existing = this.learnerRiskSnapshots.get(key);
        this.learnerRiskSnapshots.set(key, {
            ...snapshot,
            id: existing?.id ?? snapshot.id,
            createdAt: existing?.createdAt ?? snapshot.createdAt ?? new Date(),
        });
        return Promise.resolve();
    }

    public listLearnerRiskSnapshots(filter: {
        userUuid?: string;
        calculatedForDate?: string;
        cursusSessionId?: number;
        modelVersion?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerRiskSnapshot[]> {
        return Promise.resolve(
            Array.from(this.learnerRiskSnapshots.values())
                .filter((snapshot) => {
                    if (filter.userUuid && snapshot.userUuid !== filter.userUuid) return false;
                    if (filter.calculatedForDate && snapshot.calculatedForDate !== filter.calculatedForDate)
                        return false;
                    if (filter.cursusSessionId && snapshot.cursusSessionId !== filter.cursusSessionId) return false;
                    if (filter.modelVersion && snapshot.modelVersion !== filter.modelVersion) return false;
                    return true;
                })
                .sort(
                    (a, b) =>
                        b.calculatedForDate.localeCompare(a.calculatedForDate) || a.userUuid.localeCompare(b.userUuid)
                )
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public getDashboardSetting(key: string): Promise<DashboardSetting | undefined> {
        return Promise.resolve(this.dashboardSettings.get(key));
    }

    public upsertDashboardSetting(setting: Omit<DashboardSetting, "updatedAt"> & { updatedAt?: Date }): Promise<void> {
        this.dashboardSettings.set(setting.key, { ...setting, updatedAt: setting.updatedAt ?? new Date() });
        return Promise.resolve();
    }

    public createLearnerIntervention(intervention: LearnerIntervention): Promise<void> {
        this.interventions.set(intervention.id, intervention);
        return Promise.resolve();
    }

    public updateLearnerIntervention(
        id: string,
        patch: Partial<Omit<LearnerIntervention, "id" | "createdAt" | "createdBy">>
    ): Promise<LearnerIntervention | undefined> {
        const existing = this.interventions.get(id);
        if (!existing) {
            return Promise.resolve(undefined);
        }
        const updated = { ...existing, ...patch, updatedAt: patch.updatedAt ?? new Date() };
        this.interventions.set(id, updated);
        return Promise.resolve(updated);
    }

    public listLearnerInterventions(filter: {
        userUuid?: string;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerIntervention[]> {
        return Promise.resolve(
            Array.from(this.interventions.values())
                .filter((intervention) => {
                    if (filter.userUuid && intervention.userUuid !== filter.userUuid) return false;
                    if (filter.cursusSessionId && intervention.cursusSessionId !== filter.cursusSessionId) return false;
                    if (filter.status && intervention.status !== filter.status) return false;
                    return true;
                })
                .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public upsertAssignedLearners(entries: AssignedLearnerRosterEntry[]): Promise<void> {
        for (const entry of entries) {
            this.assignedLearners.set(assignedLearnerKey(entry), {
                ...entry,
                status: entry.status ?? "active",
                syncedAt: entry.syncedAt ?? new Date(),
            });
        }
        return Promise.resolve();
    }

    public listAssignedLearners(filter: {
        cursusId?: number;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<AssignedLearnerRosterEntry[]> {
        return Promise.resolve(
            Array.from(this.assignedLearners.values())
                .filter((entry) => {
                    if (filter.cursusId && entry.cursusId !== filter.cursusId) return false;
                    if (filter.cursusSessionId && entry.cursusSessionId !== filter.cursusSessionId) return false;
                    if (filter.status && entry.status !== filter.status) return false;
                    return true;
                })
                .sort((a, b) =>
                    (a.displayName ?? a.username ?? a.userUuid).localeCompare(b.displayName ?? b.username ?? b.userUuid)
                )
                .slice(filter.offset, filter.offset + filter.limit)
        );
    }

    public countAssignedLearners(filter: {
        cursusId?: number;
        cursusSessionId?: number;
        status?: string;
    }): Promise<number> {
        return this.listAssignedLearners({ ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 }).then(
            (entries) => entries.length
        );
    }

    private filterSessions(filter: Partial<CampusAttendanceFilter>): CampusAttendanceSession[] {
        return Array.from(this.sessions.values()).filter((session) => {
            if (filter.from && session.startedAt < filter.from) return false;
            if (filter.to && session.startedAt > filter.to) return false;
            if (filter.userUuid && session.userUuid !== filter.userUuid) return false;
            if (filter.username && session.username.toLowerCase() !== filter.username.toLowerCase()) return false;
            if (filter.roomId && session.roomId !== filter.roomId) return false;
            if (filter.world && session.world !== filter.world) return false;
            if (filter.campusMapId && session.campusMapId !== filter.campusMapId) return false;
            if (filter.mapSlug && session.mapSlug !== filter.mapSlug) return false;
            if (filter.cursusId && session.cursusId !== filter.cursusId) return false;
            if (filter.cursusSessionId && session.cursusSessionId !== filter.cursusSessionId) return false;
            if (filter.activeOnly && session.endedAt) return false;
            return true;
        });
    }

    private mapBreakdown(
        sessions: CampusAttendanceSession[],
        date: string,
        timezone: string
    ): Array<{ campusMapId?: number; mapSlug?: string; mapName?: string; connectedSeconds: number }> {
        const byMap = new Map<string, CampusAttendanceSession[]>();
        for (const session of sessions) {
            const key = `${session.campusMapId ?? ""}:${session.mapSlug ?? ""}`;
            byMap.set(key, [...(byMap.get(key) ?? []), session]);
        }
        return Array.from(byMap.values()).flatMap((mapSessions) => {
            const row = aggregateDailyAttendance(mapSessions, timezone).find((entry) => entry.date === date);
            if (!row) return [];
            const first = mapSessions[0];
            return [
                {
                    campusMapId: first.campusMapId,
                    mapSlug: first.mapSlug,
                    mapName: first.mapName,
                    connectedSeconds: row.totalDurationSeconds,
                },
            ];
        });
    }

    private cursusSessionBreakdown(
        sessions: CampusAttendanceSession[],
        date: string,
        timezone: string
    ): Array<{ cursusSessionId?: number; cursusSessionName?: string; connectedSeconds: number }> {
        const bySession = new Map<string, CampusAttendanceSession[]>();
        for (const session of sessions) {
            const key = `${session.cursusSessionId ?? ""}`;
            bySession.set(key, [...(bySession.get(key) ?? []), session]);
        }
        return Array.from(bySession.values()).flatMap((cursusSessions) => {
            const row = aggregateDailyAttendance(cursusSessions, timezone).find((entry) => entry.date === date);
            if (!row) return [];
            const first = cursusSessions[0];
            return [
                {
                    cursusSessionId: first.cursusSessionId,
                    cursusSessionName: first.cursusSessionName,
                    connectedSeconds: row.totalDurationSeconds,
                },
            ];
        });
    }

    private async dimensionSummary(
        filter: CampusAttendanceFilter,
        dimension: "map" | "cursus"
    ): Promise<Array<MapAttendanceSummary | CursusSessionAttendanceSummary>> {
        const sessions = this.filterSessions({ ...filter, activeOnly: false });
        const live = await this.getLiveSessions();
        const grouped = new Map<string, CampusAttendanceSession[]>();
        for (const session of sessions) {
            const key =
                dimension === "map"
                    ? `${session.campusMapId ?? ""}:${session.mapSlug ?? ""}`
                    : `${session.cursusSessionId ?? ""}`;
            grouped.set(key, [...(grouped.get(key) ?? []), session]);
        }
        return Array.from(grouped.values()).map((dimensionSessions) => {
            const daily = aggregateDailyAttendance(dimensionSessions, filter.timezone ?? "Asia/Dubai");
            const connectedSeconds = daily.reduce((sum, row) => sum + row.totalDurationSeconds, 0);
            const attendees = new Set(dimensionSessions.map((session) => session.userUuid));
            const first = dimensionSessions[0];
            const activeUsersNow = new Set(
                live
                    .filter((session) =>
                        dimension === "map"
                            ? session.campusMapId === first.campusMapId && session.mapSlug === first.mapSlug
                            : session.cursusSessionId === first.cursusSessionId
                    )
                    .map((session) => session.userUuid)
            ).size;
            if (dimension === "map") {
                return {
                    campusMapId: first.campusMapId,
                    mapSlug: first.mapSlug,
                    mapName: first.mapName,
                    uniqueAttendees: attendees.size,
                    activeUsersNow,
                    connectedSeconds,
                    connectedHours: Math.round((connectedSeconds / 3600) * 100) / 100,
                    sessionCount: dimensionSessions.length,
                    averageHoursPerAttendee: attendees.size
                        ? Math.round((connectedSeconds / attendees.size / 3600) * 100) / 100
                        : 0,
                    interactionCount: this.interactions.filter(
                        (event) =>
                            this.matchesInteractionFilter(event, filter) &&
                            this.interactionMatchesAttendanceFilter(event, {
                                ...filter,
                                campusMapId: first.campusMapId,
                                mapSlug: first.mapSlug,
                            })
                    ).length,
                    firstActivityAt: dimensionSessions.reduce<Date | undefined>(
                        (min, session) => (!min || session.startedAt < min ? session.startedAt : min),
                        undefined
                    ),
                    lastActivityAt: dimensionSessions.reduce<Date | undefined>(
                        (max, session) =>
                            !max || (session.endedAt ?? session.startedAt) > max
                                ? session.endedAt ?? session.startedAt
                                : max,
                        undefined
                    ),
                };
            }
            return {
                cursusId: first.cursusId,
                cursusName: first.cursusName,
                cursusSessionId: first.cursusSessionId,
                cursusSessionName: first.cursusSessionName,
                campusMapId: first.campusMapId,
                mapName: first.mapName,
                uniqueAttendees: attendees.size,
                activeUsersNow,
                connectedSeconds,
                connectedHours: Math.round((connectedSeconds / 3600) * 100) / 100,
                averageDailyAttendance: daily.length
                    ? Math.round((daily.length / new Set(daily.map((row) => row.date)).size) * 100) / 100
                    : 0,
                sessionCount: dimensionSessions.length,
                interactionCount: this.interactions.filter(
                    (event) =>
                        this.matchesInteractionFilter(event, filter) &&
                        this.interactionMatchesAttendanceFilter(event, {
                            ...filter,
                            cursusId: first.cursusId,
                            cursusSessionId: first.cursusSessionId,
                        })
                ).length,
            };
        });
    }

    private matchesInteractionFilter(
        event: CampusInteractionEvent,
        filter: Partial<CampusInteractionFilter & CampusAttendanceFilter>
    ): boolean {
        if (filter.from && event.occurredAt < filter.from) return false;
        if (filter.to && event.occurredAt > filter.to) return false;
        if (filter.eventCategory && event.eventCategory !== filter.eventCategory) return false;
        if (filter.eventType && event.eventType !== filter.eventType) return false;
        if (filter.actorUserUuid && event.actorUserUuid !== filter.actorUserUuid) return false;
        if (
            filter.actorUsername &&
            normalizeInteractionUsername(event.actorUsername ?? "") !==
                normalizeInteractionUsername(filter.actorUsername)
        )
            return false;
        if (filter.userUuid && event.actorUserUuid !== filter.userUuid) return false;
        if (filter.targetUserUuid && event.targetUserUuid !== filter.targetUserUuid) return false;
        if (
            filter.targetUsername &&
            normalizeInteractionUsername(event.targetUsername ?? "") !==
                normalizeInteractionUsername(filter.targetUsername)
        )
            return false;
        if (filter.roomId && event.roomId !== filter.roomId) return false;
        if (filter.world && event.world !== filter.world) return false;
        return true;
    }

    private interactionMatchesAttendanceFilter(
        event: CampusInteractionEvent,
        filter: Partial<Pick<CampusAttendanceFilter, "campusMapId" | "mapSlug" | "cursusId" | "cursusSessionId">>
    ): boolean {
        if (!filter.campusMapId && !filter.mapSlug && !filter.cursusId && !filter.cursusSessionId) {
            return true;
        }
        if (!event.actorUserUuid) {
            return false;
        }
        return this.filterSessions({
            userUuid: event.actorUserUuid,
            campusMapId: filter.campusMapId,
            mapSlug: filter.mapSlug,
            cursusId: filter.cursusId,
            cursusSessionId: filter.cursusSessionId,
        }).some((session) => sessionOverlaps(session, event.occurredAt, new Date(event.occurredAt.getTime() + 1)));
    }
}

function hourlyAggregateKey(row: CampusHourlyActivityAggregate): string {
    return [
        row.bucketStart.toISOString(),
        row.timezone,
        row.campusMapId ?? "",
        row.cursusSessionId ?? "",
        row.tagSlug ?? "",
    ].join(":");
}

function assignedLearnerKey(entry: AssignedLearnerRosterEntry): string {
    return `${entry.userUuid}:${entry.cursusSessionId ?? ""}`;
}

function addMonth(month: string): string {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 7) + "-01";
}

function sessionOverlaps(session: CampusAttendanceSession, start: Date, end: Date): boolean {
    const sessionStart = session.connectedAt ?? session.startedAt;
    const sessionEnd = session.endedAt ?? session.lastHeartbeatAt ?? new Date();
    return sessionStart < end && sessionEnd > start;
}

function peakConcurrentUsers(sessions: CampusAttendanceSession[]): number {
    const events = sessions.flatMap((session) => {
        const start = session.connectedAt ?? session.startedAt;
        const end = session.endedAt ?? session.lastHeartbeatAt ?? new Date();
        return end > start
            ? [
                  { at: start.getTime(), delta: 1 },
                  { at: end.getTime(), delta: -1 },
              ]
            : [];
    });
    let current = 0;
    let peak = 0;
    for (const event of events.sort((a, b) => a.at - b.at || b.delta - a.delta)) {
        current += event.delta;
        peak = Math.max(peak, current);
    }
    return peak;
}
