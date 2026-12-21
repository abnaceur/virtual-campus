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
    UserDailyInteractionReport,
    AssignedLearnerRosterEntry,
    GatewayAttendanceDailyRecord,
    GatewayAttendanceOutboxItem,
} from "./AnalyticsTypes";

export type CampusUserFilter = {
    search?: string;
    tag?: string;
    staffOnly?: boolean;
    onlineOnly?: boolean;
    limit: number;
    offset: number;
};

export type CampusAttendanceFilter = {
    from?: Date;
    to?: Date;
    userUuid?: string;
    username?: string;
    roomId?: string;
    world?: string;
    activeOnly?: boolean;
    timezone?: string;
    campusMapId?: number;
    mapSlug?: string;
    cursusId?: number;
    cursusSessionId?: number;
    search?: string;
    minimumHours?: number;
    onlineOnly?: boolean;
    limit: number;
    offset: number;
};

export type CampusInteractionFilter = {
    from?: Date;
    to?: Date;
    dateFrom?: string;
    dateTo?: string;
    eventCategory?: string;
    eventType?: string;
    actorUserUuid?: string;
    actorUsername?: string;
    targetUserUuid?: string;
    targetUsername?: string;
    roomId?: string;
    world?: string;
    campusMapId?: number;
    mapSlug?: string;
    cursusId?: number;
    cursusSessionId?: number;
    timezone?: string;
    limit: number;
    offset: number;
};

export interface AnalyticsRepository {
    upsertUser(user: CampusKnownUser): Promise<void>;
    startSession(session: CampusAttendanceSession): Promise<void>;
    markSessionJoined(sessionId: string): Promise<void>;
    heartbeatSession(sessionId: string, patch: Partial<CampusAttendanceSession>): Promise<void>;
    closeSession(sessionId: string, reason: string, endedAt: Date): Promise<void>;
    markSessionFailed(sessionId: string, reason: string, endedAt: Date): Promise<void>;
    getLiveSessions(): Promise<CampusAttendanceSession[]>;
    listSessions(filter: CampusAttendanceFilter): Promise<CampusAttendanceSession[]>;
    streamAttendanceSessions(
        filter: Omit<CampusAttendanceFilter, "limit" | "offset">
    ): AsyncIterable<CampusAttendanceSession>;
    listDailyAttendance(filter: CampusAttendanceFilter): Promise<CampusDailyAttendance[]>;
    streamAttendanceReport(
        filter: Omit<CampusAttendanceFilter, "limit" | "offset">
    ): AsyncIterable<CampusDailyAttendance>;
    listUserAttendanceSummaries(
        filter: CampusAttendanceFilter
    ): Promise<{ items: UserAttendanceSummary[]; total: number }>;
    getUserAttendanceCalendar(input: {
        userUuid: string;
        month: string;
        timezone: string;
        campusMapId?: number;
        mapSlug?: string;
        cursusId?: number;
        cursusSessionId?: number;
    }): Promise<UserAttendanceCalendar>;
    getUserAttendanceDay(input: {
        userUuid: string;
        date: string;
        timezone: string;
        campusMapId?: number;
        mapSlug?: string;
        cursusId?: number;
        cursusSessionId?: number;
    }): Promise<UserAttendanceDayDetail>;
    getAttendanceDashboard(filter: CampusAttendanceFilter): Promise<AttendanceDashboard>;
    getAttendanceByMap(filter: CampusAttendanceFilter): Promise<MapAttendanceSummary[]>;
    getAttendanceByCursusSession(filter: CampusAttendanceFilter): Promise<CursusSessionAttendanceSummary[]>;
    recalculateUserDates(userUuid: string, dates: string[], timezone: string): Promise<void>;
    finalizeStaleSessions(now: Date): Promise<number>;
    enqueueGatewayAttendance(records: GatewayAttendanceDailyRecord[]): Promise<void>;
    claimGatewayAttendance(limit: number, now: Date): Promise<GatewayAttendanceOutboxItem[]>;
    markGatewayAttendanceDelivered(items: GatewayAttendanceOutboxItem[], deliveredAt: Date): Promise<void>;
    markGatewayAttendanceFailed(items: GatewayAttendanceOutboxItem[], error: string, retryAt: Date): Promise<void>;
    assignTag(tag: CampusUserTag): Promise<void>;
    revokeTag(userUuid: string, tag: string, revokedBy?: string): Promise<void>;
    getActiveTags(userUuid: string): Promise<string[]>;
    listTagDefinitions(): Promise<CampusTagDefinition[]>;
    getTagDefinition(slug: string): Promise<CampusTagDefinition | undefined>;
    upsertTagDefinition(
        tag: Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">
    ): Promise<void>;
    deleteTagDefinition(slug: string): Promise<void>;
    seedTagDefinitions(
        tags: Array<Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">>
    ): Promise<void>;
    listUsers(filter: CampusUserFilter): Promise<CampusKnownUser[]>;
    getUser(userUuid: string): Promise<CampusKnownUser | undefined>;
    addInteractionEvents(events: CampusInteractionEvent[]): Promise<void>;
    listInteractionEvents(filter: CampusInteractionFilter): Promise<CampusInteractionEvent[]>;
    listUserDailyInteractionReports(
        filter: CampusInteractionFilter
    ): Promise<{ items: UserDailyInteractionReport[]; total: number }>;
    getUserDailyInteractionReport(input: {
        username: string;
        date: string;
        timezone: string;
        cursusSessionId?: number;
        campusMapId?: number;
    }): Promise<UserDailyInteractionReport | undefined>;
    streamUserDailyInteractionReports(
        filter: Omit<CampusInteractionFilter, "limit" | "offset">
    ): AsyncIterable<UserDailyInteractionReport>;
    addAuditLog(log: CampusAdminAuditLog): Promise<void>;
    listAuditLogs(filter: { limit: number; offset: number }): Promise<CampusAdminAuditLog[]>;
    getDashboardSummary(filter: {
        from?: Date;
        to?: Date;
        world?: string;
        roomId?: string;
    }): Promise<CampusDashboardSummary>;
    upsertHourlyAggregate(row: CampusHourlyActivityAggregate): Promise<void>;
    listHourlyActivity(filter: CampusAttendanceFilter): Promise<CampusHourlyActivityAggregate[]>;
    upsertLearnerDailyEngagement(row: LearnerDailyEngagement): Promise<void>;
    listLearnerDailyEngagement(filter: CampusAttendanceFilter): Promise<LearnerDailyEngagement[]>;
    saveLearnerRiskSnapshot(snapshot: LearnerRiskSnapshot): Promise<void>;
    listLearnerRiskSnapshots(filter: {
        userUuid?: string;
        calculatedForDate?: string;
        cursusSessionId?: number;
        modelVersion?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerRiskSnapshot[]>;
    getDashboardSetting(key: string): Promise<DashboardSetting | undefined>;
    upsertDashboardSetting(setting: Omit<DashboardSetting, "updatedAt"> & { updatedAt?: Date }): Promise<void>;
    createLearnerIntervention(intervention: LearnerIntervention): Promise<void>;
    updateLearnerIntervention(
        id: string,
        patch: Partial<Omit<LearnerIntervention, "id" | "createdAt" | "createdBy">>
    ): Promise<LearnerIntervention | undefined>;
    listLearnerInterventions(filter: {
        userUuid?: string;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<LearnerIntervention[]>;
    upsertAssignedLearners(entries: AssignedLearnerRosterEntry[]): Promise<void>;
    listAssignedLearners(filter: {
        cursusId?: number;
        cursusSessionId?: number;
        status?: string;
        limit: number;
        offset: number;
    }): Promise<AssignedLearnerRosterEntry[]>;
    countAssignedLearners(filter: { cursusId?: number; cursusSessionId?: number; status?: string }): Promise<number>;
}
