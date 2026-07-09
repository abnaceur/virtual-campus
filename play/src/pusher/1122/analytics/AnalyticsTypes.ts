import type { AvailabilityStatus } from "@workadventure/messages";

export type CampusJoinStatus = "started" | "connected" | "failed" | "closed";

export type CampusAttendanceSession = {
    sessionId: string;
    userUuid: string;
    email?: string;
    displayName: string;
    roomId: string;
    roomName: string;
    world: string;
    tabId?: string;
    startedAt: Date;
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
    position?: { x: number; y: number };
};

export type CampusKnownUser = {
    userUuid: string;
    email?: string;
    displayName: string;
    avatarName?: string;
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
    actorDisplayName?: string;
    targetUserUuid?: string;
    targetDisplayName?: string;
    roomId?: string;
    roomName?: string;
    world?: string;
    spaceName?: string;
    groupId?: string;
    position?: { x: number; y: number };
    metadata?: Record<string, unknown>;
    occurredAt: Date;
};

export type CampusDailyAttendance = {
    date: string;
    userUuid: string;
    email?: string;
    displayName: string;
    world: string;
    roomId: string;
    sessionsCount: number;
    totalDurationSeconds: number;
    firstJoinAt: Date;
    lastLeaveAt?: Date;
    activeMinutes: number;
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
