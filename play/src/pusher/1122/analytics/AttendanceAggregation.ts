import type { CampusAttendanceSession, CampusDailyAttendance, GatewayAttendanceDailyRecord } from "./AnalyticsTypes";

export type AttendanceInterval = {
    start: Date;
    end: Date;
    session: CampusAttendanceSession;
};

type DateParts = {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
};

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

export function localDateString(date: Date, timezone: string): string {
    const parts = getZonedParts(date, timezone);
    return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function addLocalDays(date: string, days: number): string {
    const [year, month, day] = date.split("-").map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day + days));
    return utc.toISOString().slice(0, 10);
}

export function localDateStartUtc(date: string, timezone: string): Date {
    const [year, month, day] = date.split("-").map(Number);
    return zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, timezone);
}

export function splitIntervalByLocalDate(
    start: Date,
    end: Date,
    timezone: string
): Array<{ date: string; start: Date; end: Date }> {
    if (end <= start) {
        return [];
    }

    const parts: Array<{ date: string; start: Date; end: Date }> = [];
    let cursor = start;

    while (cursor < end) {
        const date = localDateString(cursor, timezone);
        const nextMidnight = localDateStartUtc(addLocalDays(date, 1), timezone);
        const partEnd = nextMidnight < end ? nextMidnight : end;
        parts.push({ date, start: cursor, end: partEnd });
        cursor = partEnd;
    }

    return parts;
}

export function mergeIntervals(intervals: Array<{ start: Date; end: Date }>): Array<{ start: Date; end: Date }> {
    const sorted = intervals
        .filter((interval) => interval.end > interval.start)
        .sort((a, b) => a.start.getTime() - b.start.getTime());
    const merged: Array<{ start: Date; end: Date }> = [];

    for (const interval of sorted) {
        const previous = merged[merged.length - 1];
        if (!previous || interval.start.getTime() > previous.end.getTime()) {
            merged.push({ ...interval });
            continue;
        }
        if (interval.end > previous.end) {
            previous.end = interval.end;
        }
    }

    return merged;
}

export function aggregateDailyAttendance(
    sessions: CampusAttendanceSession[],
    timezone: string,
    now: Date = new Date(),
    staleGraceSeconds = 180
): CampusDailyAttendance[] {
    const grouped = new Map<
        string,
        { sessions: CampusAttendanceSession[]; intervals: Array<{ start: Date; end: Date }> }
    >();

    for (const session of sessions) {
        if (session.joinStatus !== "connected" && session.joinStatus !== "closed" && session.joinStatus !== "expired") {
            continue;
        }

        const start =
            session.connectedAt ??
            (session.joinStatus === "closed" || session.joinStatus === "expired" ? session.startedAt : undefined);
        if (!start) {
            continue;
        }

        const heartbeatEnd = session.lastHeartbeatAt
            ? new Date(session.lastHeartbeatAt.getTime() + staleGraceSeconds * 1000)
            : undefined;
        const end = session.endedAt ?? (heartbeatEnd && heartbeatEnd < now ? heartbeatEnd : now);
        if (end <= start) {
            continue;
        }

        for (const part of splitIntervalByLocalDate(start, end, timezone)) {
            const key = `${part.date}:${session.userUuid}`;
            const bucket = grouped.get(key) ?? { sessions: [], intervals: [] };
            bucket.sessions.push(session);
            bucket.intervals.push({ start: part.start, end: part.end });
            grouped.set(key, bucket);
        }
    }

    return Array.from(grouped.entries())
        .map(([key, bucket]) => {
            const [date] = key.split(":");
            const merged = mergeIntervals(bucket.intervals);
            const totalDurationSeconds = merged.reduce(
                (sum, interval) =>
                    sum + Math.max(0, Math.floor((interval.end.getTime() - interval.start.getTime()) / 1000)),
                0
            );
            const sessionsForDay = uniqueSessions(bucket.sessions);
            const identity = sessionsForDay.slice().sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];

            return {
                date,
                timezone,
                userUuid: identity.userUuid,
                username: identity.username,
                email: identity.email,
                displayName: identity.displayName,
                sessionsCount: sessionsForDay.length,
                mapCount: new Set(
                    sessionsForDay
                        .filter((session) => isPositiveInteger(session.campusMapId))
                        .map((session) => session.campusMapId)
                ).size,
                cursusSessionCount: new Set(
                    sessionsForDay
                        .filter((session) => session.cursusSessionId !== undefined)
                        .map((session) => session.cursusSessionId)
                ).size,
                totalDurationSeconds,
                firstJoinAt: merged[0]?.start ?? identity.connectedAt ?? identity.startedAt,
                lastLeaveAt: merged[merged.length - 1]?.end,
                activeMinutes: Math.ceil(totalDurationSeconds / 60),
            };
        })
        .sort(
            (a, b) =>
                b.date.localeCompare(a.date) || (a.username ?? a.displayName).localeCompare(b.username ?? b.displayName)
        );
}

export function aggregateGatewayAttendance(
    sessions: CampusAttendanceSession[],
    timezone: string,
    now: Date = new Date(),
    staleGraceSeconds = 180
): GatewayAttendanceDailyRecord[] {
    const grouped = new Map<
        string,
        {
            sessions: CampusAttendanceSession[];
            intervals: Array<{ start: Date; end: Date }>;
            date: string;
            username: string;
            cursusId: number;
            cursusSessionId: number;
        }
    >();

    for (const session of sessions) {
        const cursusId = Number(session.cursusId);
        const cursusSessionId = Number(session.cursusSessionId);
        if (
            (session.joinStatus !== "connected" &&
                session.joinStatus !== "closed" &&
                session.joinStatus !== "expired") ||
            !session.username?.trim() ||
            !Number.isInteger(cursusId) ||
            cursusId < 1 ||
            !Number.isInteger(cursusSessionId) ||
            cursusSessionId < 1
        ) {
            continue;
        }
        const start =
            session.connectedAt ??
            (session.joinStatus === "closed" || session.joinStatus === "expired" ? session.startedAt : undefined);
        if (!start) continue;
        const heartbeatEnd = session.lastHeartbeatAt
            ? new Date(session.lastHeartbeatAt.getTime() + staleGraceSeconds * 1000)
            : undefined;
        const end = session.endedAt ?? (heartbeatEnd && heartbeatEnd < now ? heartbeatEnd : now);
        if (end <= start) continue;

        const canonicalUsername = session.username.trim().toLowerCase();
        for (const part of splitIntervalByLocalDate(start, end, timezone)) {
            const key = JSON.stringify([part.date, canonicalUsername, cursusSessionId]);
            const bucket = grouped.get(key) ?? {
                sessions: [],
                intervals: [],
                date: part.date,
                username: session.username.trim(),
                cursusId,
                cursusSessionId,
            };
            bucket.sessions.push(session);
            bucket.intervals.push({ start: part.start, end: part.end });
            grouped.set(key, bucket);
        }
    }

    return Array.from(grouped.values())
        .map((bucket) => {
            const merged = mergeIntervals(bucket.intervals);
            const sessionsForDay = uniqueSessions(bucket.sessions);
            const identity = sessionsForDay.slice().sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
            return {
                username: identity.username.trim(),
                oauthUserId: identity.userUuid,
                cursusId: bucket.cursusId,
                cursusSessionId: bucket.cursusSessionId,
                campusMapIds: Array.from(
                    new Set(sessionsForDay.map((session) => session.campusMapId).filter(isPositiveInteger))
                ).sort((a, b) => a - b),
                attendanceDate: bucket.date,
                timezone,
                uniqueConnectedSeconds: merged.reduce(
                    (total, interval) => total + Math.floor((interval.end.getTime() - interval.start.getTime()) / 1000),
                    0
                ),
                sessionCount: sessionsForDay.length,
                firstConnectedAt: merged[0]?.start,
                lastDisconnectedAt: merged[merged.length - 1]?.end,
                calculationVersion: "v1",
                sourceUpdatedAt: now,
            };
        })
        .sort(
            (a, b) =>
                a.attendanceDate.localeCompare(b.attendanceDate) ||
                a.username.localeCompare(b.username) ||
                a.cursusSessionId - b.cursusSessionId
        );
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function affectedLocalDates(start: Date, end: Date, timezone: string): string[] {
    return splitIntervalByLocalDate(start, end, timezone).map((part) => part.date);
}

function uniqueSessions(sessions: CampusAttendanceSession[]): CampusAttendanceSession[] {
    const seen = new Set<string>();
    return sessions.filter((session) => {
        if (seen.has(session.sessionId)) {
            return false;
        }
        seen.add(session.sessionId);
        return true;
    });
}

function zonedTimeToUtc(parts: DateParts, timezone: string): Date {
    let utc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);

    for (let attempt = 0; attempt < 3; attempt += 1) {
        const zoned = getZonedParts(new Date(utc), timezone);
        const zonedAsUtc = Date.UTC(zoned.year, zoned.month - 1, zoned.day, zoned.hour, zoned.minute, zoned.second);
        const targetAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
        const delta = zonedAsUtc - targetAsUtc;
        if (delta === 0) {
            break;
        }
        utc -= delta;
    }

    return new Date(utc);
}

function getZonedParts(date: Date, timezone: string): DateParts {
    const formatter = getFormatter(timezone);
    const values: Record<string, number> = {};
    for (const part of formatter.formatToParts(date)) {
        if (part.type !== "literal") {
            values[part.type] = Number(part.value);
        }
    }

    return {
        year: values.year,
        month: values.month,
        day: values.day,
        hour: values.hour === 24 ? 0 : values.hour,
        minute: values.minute,
        second: values.second,
    };
}

function getFormatter(timezone: string): Intl.DateTimeFormat {
    const existing = dateTimeFormatters.get(timezone);
    if (existing) {
        return existing;
    }

    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        hourCycle: "h23",
    });
    dateTimeFormatters.set(timezone, formatter);
    return formatter;
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}
