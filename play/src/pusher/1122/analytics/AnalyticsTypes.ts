import type { AvailabilityStatus } from "@workadventure/messages";

export type CampusJoinStatus = "started" | "connected" | "failed" | "closed" | "expired";

export type CampusAttendanceSession = {
    sessionId: string;
    userUuid: string;
    username: string;
    email?: string;
    displayName: string;
    roomId: string;
    roomName: string;
    world: string;
    campusMapId?: number;
    mapSlug?: string;
    mapName?: string;
    cursusId?: number;
    cursusName?: string;
    cursusSessionId?: number;
    cursusSessionName?: string;
    tabId?: string;
    startedAt: Date;
    connectedAt?: Date;
    endedAt?: Date;
    durationSeconds?: number;
    closeReason?: string;
    joinStatus: CampusJoinStatus;
    isDuplicateConnection: boolean;
    cameraInitialState: boolean;
    microphoneInitialState: boolean;
    lastCameraState: boolean;
    lastMicrophoneState: boolean;
    availabilityStatus: AvailabilityStatus;
    ipHash: string;
    userAgentHash: string;
    tags: string[];
    staffBadgeEnabled: boolean;
    lastSeenAt: Date;
    lastHeartbeatAt?: Date;
    identitySource?: string;
    dimensionSource?: string;
    position?: { x: number; y: number };
};

export type CampusKnownUser = {
    userUuid: string;
    username: string;
    email?: string;
    displayName: string;
    avatarName?: string;
    cursusId?: number;
    cursusSessionId?: number;
    cursusName?: string;
    cursusSessionName?: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
    lastRoomId?: string;
    lastWorld?: string;
    lastIpHash?: string;
    lastUserAgentHash?: string;
    source: string;
    tags?: string[];
};

export type CampusUserTag = {
    userUuid: string;
    tag: string;
    source: "oauth" | "admin";
    assignedBy?: string;
    assignedAt: Date;
    revokedBy?: string;
    revokedAt?: Date;
    isActive: boolean;
};

export type CampusInteractionEvent = {
    eventId: string;
    eventType: string;
    eventCategory: string;
    actorUserUuid?: string;
    actorUsername?: string;
    actorDisplayName?: string;
    targetUserUuid?: string;
    targetUsername?: string;
    targetDisplayName?: string;
    roomId?: string;
    roomName?: string;
    world?: string;
    spaceName?: string;
    groupId?: string;
    campusMapId?: number;
    mapSlug?: string;
    cursusId?: number;
    cursusSessionId?: number;
    position?: { x: number; y: number };
    metadata?: Record<string, unknown>;
    occurredAt: Date;
};

export type CampusDailyAttendance = {
    date: string;
    timezone?: string;
    userUuid: string;
    username?: string;
    email?: string;
    displayName: string;
    world?: string;
    roomId?: string;
    sessionsCount: number;
    mapCount?: number;
    cursusSessionCount?: number;
    totalDurationSeconds: number;
    firstJoinAt: Date;
    lastLeaveAt?: Date;
    activeMinutes: number;
};

export type GatewayAttendanceDailyRecord = {
    username: string;
    oauthUserId: string;
    cursusId: number;
    cursusSessionId: number;
    campusMapIds: number[];
    attendanceDate: string;
    timezone: string;
    uniqueConnectedSeconds: number;
    sessionCount: number;
    firstConnectedAt?: Date;
    lastDisconnectedAt?: Date;
    calculationVersion: string;
    sourceUpdatedAt: Date;
};

export type GatewayAttendanceOutboxItem = {
    id: number;
    record: GatewayAttendanceDailyRecord;
    attempts: number;
};

export type UserAttendanceSummary = {
    userUuid: string;
    username: string;
    email?: string;
    displayName?: string;
    cursusSessionName?: string;
    daysAttended: number;
    totalConnectedSeconds: number;
    averageDailySeconds: number;
    firstAttendanceAt?: Date;
    lastAttendanceAt?: Date;
    currentlyOnline: boolean;
};

export type UserAttendanceCalendar = {
    user: {
        userUuid: string;
        username: string;
        email?: string;
        displayName?: string;
    };
    month: string;
    timezone: string;
    summary: {
        daysAttended: number;
        totalConnectedSeconds: number;
        averageDailySeconds: number;
    };
    days: Array<{
        date: string;
        connectedSeconds: number;
        hours: number;
        sessionCount: number;
        firstConnectedAt?: Date;
        lastDisconnectedAt?: Date;
        maps: Array<{
            campusMapId?: number;
            mapSlug?: string;
            mapName?: string;
            connectedSeconds: number;
        }>;
    }>;
};

export type UserAttendanceDayDetail = {
    date: string;
    timezone: string;
    userUuid: string;
    username: string;
    connectedSeconds: number;
    intervals: Array<{ start: Date; end: Date; connectedSeconds: number }>;
    sessions: CampusAttendanceSession[];
    maps: Array<{ campusMapId?: number; mapSlug?: string; mapName?: string; connectedSeconds: number }>;
    cursusSessions: Array<{ cursusSessionId?: number; cursusSessionName?: string; connectedSeconds: number }>;
    interactionCount: number;
    interactionBreakdown: Array<{ eventType: string; eventCategory: string; count: number }>;
    uniquePeerCount: number;
    hasOpenSession: boolean;
};

export type UserDailyInteractionReport = {
    date: string;
    timezone: string;
    userUuid: string;
    username: string;
    displayName?: string;
    cursusSessionId?: number;
    cursusSessionName?: string;
    totalInteractions: number;
    categories: Array<{ category: string; count: number }>;
    types: Array<{
        eventType: string;
        eventCategory: string;
        count: number;
        uniqueTargetCount: number;
    }>;
    uniquePeerCount: number;
    firstInteractionAt?: Date;
    lastInteractionAt?: Date;
};

export type MapAttendanceSummary = {
    campusMapId?: number;
    mapSlug?: string;
    mapName?: string;
    uniqueAttendees: number;
    activeUsersNow: number;
    connectedSeconds: number;
    connectedHours: number;
    sessionCount: number;
    averageHoursPerAttendee: number;
    interactionCount: number;
    firstActivityAt?: Date;
    lastActivityAt?: Date;
};

export type CursusSessionAttendanceSummary = {
    cursusId?: number;
    cursusName?: string;
    cursusSessionId?: number;
    cursusSessionName?: string;
    campusMapId?: number;
    mapName?: string;
    uniqueAttendees: number;
    activeUsersNow: number;
    connectedSeconds: number;
    connectedHours: number;
    averageDailyAttendance: number;
    sessionCount: number;
    interactionCount: number;
};

export type AttendanceDashboard = {
    uniqueAttendees: number;
    connectedHours: number;
    activeUsersNow: number;
    attendanceDays: number;
    averageHoursPerAttendee: number;
    medianHoursPerAttendee: number;
    peakConcurrentUsers: number;
    totalSessions: number;
    totalInteractions: number;
    dailyTrend: Array<{
        date: string;
        uniqueAttendees: number;
        connectedSeconds: number;
        sessions: number;
        interactions: number;
    }>;
    maps: MapAttendanceSummary[];
    cursusSessions: CursusSessionAttendanceSummary[];
    topUsers: UserAttendanceSummary[];
    activityTimeline: Array<{ occurredAt: Date; eventType: string; count: number }>;
};

export type CampusDashboardSummary = {
    activeUsers: number;
    activeSessions: number;
    usersToday: number;
    sessionsToday: number;
    averageSessionMinutes: number;
    totalAttendanceHours: number;
    usersWithTags: number;
    topRooms: Array<{ roomId: string; world: string; sessions: number; durationSeconds: number }>;
    topInteractions: Array<{ eventType: string; count: number }>;
    staffOnline: number;
};

export type CampusTagDefinition = {
    slug: string;
    label: string;
    description?: string;
    category: string;
    color: string;
    textColor: string;
    visualBadgeEnabled: boolean;
    system: boolean;
    active: boolean;
    sortOrder: number;
    usageCount: number;
    assignedUsersCount: number;
    onlineUsersCount: number;
    createdAt?: Date;
    updatedAt?: Date;
};

export type CampusAdminAuditLog = {
    adminUserUuid?: string;
    adminEmail?: string;
    action: string;
    targetType: string;
    targetId: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    ipHash?: string;
    createdAt: Date;
};

export type CampusAnalyticsSettings = {
    analyticsEnabled: boolean;
    captureInteractions: boolean;
    captureMovement: boolean;
    movementSampleSeconds: number;
    movementDistanceThreshold: number;
    staffBadgeEnabled: boolean;
    staffBadgeLabel: string;
    staffBadgeBackground: string;
    staffBadgeText: string;
    reportTimezone: string;
};

export type CampusHourlyActivityAggregate = {
    bucketStart: Date;
    timezone: string;
    campusMapId?: number;
    mapSlug?: string;
    cursusId?: number;
    cursusSessionId?: number;
    tagSlug?: string;
    uniqueUsers: number;
    peakConcurrentUsers: number;
    connectedSeconds: number;
    sessionCount: number;
    successfulJoinCount: number;
    failedJoinCount: number;
    expiredSessionCount: number;
    duplicateSessionCount: number;
    interactionCount: number;
    uniqueInteractors: number;
    staffConnectedSeconds: number;
};

export type LearnerDailyEngagement = {
    attendanceDate: string;
    timezone: string;
    userUuid: string;
    cursusId?: number;
    cursusSessionId?: number;
    connectedSeconds: number;
    activeSessionCount: number;
    successfulJoinCount: number;
    failedJoinCount: number;
    duplicateSessionCount: number;
    interactionCount: number;
    uniquePeerCount: number;
    staffInteractionCount: number;
    mapCount: number;
    firstConnectedAt?: Date;
    lastDisconnectedAt?: Date;
    longestSessionSeconds: number;
    attendanceTargetMet: boolean;
    calculatedAt?: Date;
};

export type LearnerRiskSnapshot = {
    id: string;
    calculatedForDate: string;
    timezone: string;
    userUuid: string;
    cursusSessionId?: number;
    riskScore: number;
    riskLevel: "Healthy" | "Watch" | "At risk" | "Critical" | "Insufficient data";
    riskFactors: Record<string, unknown>;
    metrics: Record<string, unknown>;
    modelVersion: string;
    createdAt?: Date;
};

export type LearnerIntervention = {
    id: string;
    userUuid: string;
    cursusSessionId?: number;
    riskSnapshot: Record<string, unknown>;
    interventionType: string;
    status: string;
    priority: string;
    note: string;
    assignedAdminUuid?: string;
    dueAt?: Date;
    resolvedAt?: Date;
    resolutionNote?: string;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
};

export type DashboardSetting = {
    key: string;
    value: Record<string, unknown>;
    updatedBy?: string;
    updatedAt: Date;
};

export type AssignedLearnerRosterEntry = {
    userUuid: string;
    username?: string;
    email?: string;
    displayName?: string;
    cursusId?: number;
    cursusSessionId?: number;
    source: "gateway" | "import" | "manual";
    status: "active" | "inactive" | "archived";
    assignedAt?: Date;
    syncedAt?: Date;
};
