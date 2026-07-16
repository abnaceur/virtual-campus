import { randomUUID } from "crypto";
import { VC_REPORT_TIMEZONE } from "../../enums/EnvironmentVariable";
import type { CampusAttendanceFilter } from "../analytics/AnalyticsRepository";
import type {
    AttendanceDashboard,
    CampusHourlyActivityAggregate,
    CursusSessionAttendanceSummary,
    DashboardSetting,
    LearnerDailyEngagement,
    LearnerIntervention,
    LearnerRiskSnapshot,
    MapAttendanceSummary,
} from "../analytics/AnalyticsTypes";
import {
    calculateLearnerRisk,
    DEFAULT_LEARNER_RISK_SETTINGS,
    type LearnerRiskSettings,
} from "../analytics/LearnerRiskEngine";
import { analyticsRepository } from "../db/Database";

export type AnalyticsDashboardFilter = CampusAttendanceFilter & {
    comparisonMode?: string;
    comparisonCursusSessionId?: number;
    includeStaff?: boolean;
    includeDuplicateConnections?: boolean;
    activeUsersOnly?: boolean;
    weekdays?: number[];
    hourFrom?: number;
    hourTo?: number;
    userStatus?: string;
    tag?: string;
    eventCategory?: string;
};

export type AnalyticsEnvelope<T> = {
    filters: Record<string, unknown>;
    period: {
        from?: string;
        to?: string;
        timezone: string;
    };
    comparisonPeriod?: {
        from?: string;
        to?: string;
    };
    generatedAt: string;
    dataFreshness: {
        liveDataAt: string;
        aggregatesUpdatedAt?: string;
    };
    data: T;
};

const DEFAULT_RISK_DISTRIBUTION = {
    Healthy: 0,
    Watch: 0,
    "At risk": 0,
    Critical: 0,
    "Insufficient data": 0,
};

export class Admin1122DecisionDashboardService {
    public async getOverview(filter: AnalyticsDashboardFilter): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [dashboard, hourly, risks, interventions, liveSessions, assignedLearnerCount, learnerDailyRows] =
            await Promise.all([
                analyticsRepository.getAttendanceDashboard(filter),
                analyticsRepository.listHourlyActivity(filter),
                analyticsRepository.listLearnerRiskSnapshots({ limit: filter.limit, offset: filter.offset }),
                analyticsRepository.listLearnerInterventions({ status: "open", limit: 10, offset: 0 }),
                analyticsRepository.getLiveSessions(),
                analyticsRepository.countAssignedLearners({
                    cursusId: filter.cursusId,
                    cursusSessionId: filter.cursusSessionId,
                    status: "active",
                }),
                analyticsRepository.listLearnerDailyEngagement(filter),
            ]);

        const liveLearners = liveSessions.filter(
            (session) => !session.tags.includes("staff") && !session.staffBadgeEnabled
        );
        const liveStaff = liveSessions.filter((session) => session.tags.includes("staff") || session.staffBadgeEnabled);
        const successfulJoins = sum(hourly, "successfulJoinCount");
        const failedJoins = sum(hourly, "failedJoinCount");
        const duplicateSessions = sum(hourly, "duplicateSessionCount");
        const totalJoins = successfulJoins + failedJoins;
        const activeCursusSessions = new Set(
            dashboard.cursusSessions.map((item) => item.cursusSessionId).filter(Boolean)
        );
        const activeMaps = new Set(dashboard.maps.map((item) => item.campusMapId ?? item.mapSlug).filter(Boolean));
        const learnersMeetingTarget = new Set(
            learnerDailyRows.filter((row) => row.attendanceTargetMet).map((row) => row.userUuid)
        ).size;

        return this.envelope(filter, {
            kpis: {
                activeLearnersNow: liveLearners.length,
                activeStaffAndMentorsNow: liveStaff.length,
                uniqueLearnersToday: dashboard.uniqueAttendees,
                attendanceRateToday: assignedLearnerCount === 0 ? null : learnersMeetingTarget / assignedLearnerCount,
                averageConnectedHoursPerLearner: dashboard.averageHoursPerAttendee,
                medianConnectedHours: dashboard.medianHoursPerAttendee,
                learnersBelowAttendanceTarget:
                    assignedLearnerCount === 0
                        ? risks.filter((risk) => risk.riskFactors.lowAttendance !== undefined).length
                        : Math.max(assignedLearnerCount - learnersMeetingTarget, 0),
                learnersWithNoActivityDuringRiskWindow: risks.filter(
                    (risk) => risk.riskFactors.inactivity !== undefined
                ).length,
                totalInteractions: dashboard.totalInteractions,
                peerInteractionParticipationRate: participationRate(hourly),
                staffToLearnerLiveRatio: liveLearners.length === 0 ? null : liveStaff.length / liveLearners.length,
                failedJoinRate: totalJoins === 0 ? 0 : failedJoins / totalJoins,
                duplicateSessionRate: dashboard.totalSessions === 0 ? 0 : duplicateSessions / dashboard.totalSessions,
                activeCursusSessions: activeCursusSessions.size,
                activeMaps: activeMaps.size,
            },
            attendanceTrend: dashboard.dailyTrend.map((point) => ({
                ...point,
                connectedHours: point.connectedSeconds / 3600,
                attendanceRate: null,
            })),
            engagementHealthDistribution: riskDistribution(risks),
            requiresAttention: buildInsights(dashboard, hourly, risks, interventions),
            dataQuality: {
                assignedLearnerRosterAvailable: assignedLearnerCount > 0,
                assignedLearnerCount,
                learnersMeetingAttendanceTarget: learnersMeetingTarget,
                attendanceRateUsesAssignedRoster: assignedLearnerCount > 0,
                note:
                    assignedLearnerCount > 0
                        ? "Attendance rate uses the synchronized assigned-learner roster."
                        : "Attendance rate is withheld until the assigned-learner roster table is populated.",
            },
        });
    }

    public async getAttendanceTrend(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const dashboard = await analyticsRepository.getAttendanceDashboard(filter);
        return this.envelope(filter, {
            points: dashboard.dailyTrend.map((point) => ({
                ...point,
                connectedHours: point.connectedSeconds / 3600,
                attendanceRate: null,
            })),
        });
    }

    public async getAttendanceMatrix(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const rows = await analyticsRepository.listLearnerDailyEngagement(filter);
        return this.envelope(filter, {
            rows: rows.map((row) => ({
                userUuid: row.userUuid,
                date: row.attendanceDate,
                connectedHours: row.connectedSeconds / 3600,
                sessions: row.activeSessionCount,
                mapCount: row.mapCount,
                state: attendanceCellState(row, filter.minimumHours ?? 0.5),
                firstConnectedAt: row.firstConnectedAt,
                lastDisconnectedAt: row.lastDisconnectedAt,
            })),
        });
    }

    public async getHourlyActivity(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const rows = await analyticsRepository.listHourlyActivity(filter);
        return this.envelope(filter, { points: rows.map(hourlyPoint) });
    }

    public async listLearners(filter: AnalyticsDashboardFilter): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [engagementRows, risks] = await Promise.all([
            analyticsRepository.listLearnerDailyEngagement(filter),
            analyticsRepository.listLearnerRiskSnapshots({ limit: filter.limit, offset: filter.offset }),
        ]);
        const riskByUser = new Map(risks.map((risk) => [risk.userUuid, risk]));
        return this.envelope(filter, {
            items: engagementRows.map((row) => ({
                ...row,
                connectedHours: row.connectedSeconds / 3600,
                risk: riskByUser.get(row.userUuid),
            })),
            limit: filter.limit,
            offset: filter.offset,
        });
    }

    public async getLearner(
        userUuid: string,
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [user, engagementRows, sessions, interactions, risks, interventions] = await Promise.all([
            analyticsRepository.getUser(userUuid),
            analyticsRepository.listLearnerDailyEngagement({ ...filter, userUuid }),
            analyticsRepository.listSessions({ ...filter, userUuid }),
            analyticsRepository.listInteractionEvents({ ...filter, actorUserUuid: userUuid }),
            analyticsRepository.listLearnerRiskSnapshots({ userUuid, limit: 10, offset: 0 }),
            analyticsRepository.listLearnerInterventions({ userUuid, limit: 20, offset: 0 }),
        ]);
        return this.envelope(filter, {
            user: user ?? { userUuid },
            dailyEngagement: engagementRows,
            sessions,
            interactions,
            currentRisk: risks[0] ?? null,
            interventions,
        });
    }

    public async getLearnerRisk(
        userUuid: string,
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const risks = await analyticsRepository.listLearnerRiskSnapshots({
            userUuid,
            limit: filter.limit,
            offset: filter.offset,
        });
        return this.envelope(filter, { items: risks });
    }

    public async listCursusSessions(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const items = await analyticsRepository.getAttendanceByCursusSession(filter);
        return this.envelope(filter, { items: items.map(cursusPerformance) });
    }

    public async getCursusSession(
        cursusSessionId: number,
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [items, learners] = await Promise.all([
            analyticsRepository.getAttendanceByCursusSession({ ...filter, cursusSessionId }),
            analyticsRepository.listLearnerDailyEngagement({ ...filter, cursusSessionId }),
        ]);
        return this.envelope(filter, { summary: items[0] ?? null, learners });
    }

    public async listMaps(filter: AnalyticsDashboardFilter): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const items = await analyticsRepository.getAttendanceByMap(filter);
        return this.envelope(filter, { items: items.map(mapPerformance) });
    }

    public async getMap(
        id: number,
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [items, hourly] = await Promise.all([
            analyticsRepository.getAttendanceByMap({ ...filter, campusMapId: id }),
            analyticsRepository.listHourlyActivity({ ...filter, campusMapId: id }),
        ]);
        return this.envelope(filter, { summary: items[0] ?? null, hourly: hourly.map(hourlyPoint) });
    }

    public async getInteractions(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const dashboard = await analyticsRepository.getAttendanceDashboard(filter);
        const hourly = await analyticsRepository.listHourlyActivity(filter);
        return this.envelope(filter, {
            totalInteractions: dashboard.totalInteractions,
            participationRate: participationRate(hourly),
            timeline: dashboard.activityTimeline,
        });
    }

    public async getInteractionNetwork(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const events = await analyticsRepository.listInteractionEvents({
            ...filter,
            eventCategory: filter.eventCategory,
            limit: Math.min(filter.limit, 500),
            offset: filter.offset,
        });
        return this.envelope(filter, buildInteractionNetwork(events));
    }

    public async getStaffCoverage(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const hourly = await analyticsRepository.listHourlyActivity(filter);
        return this.envelope(filter, {
            points: hourly.map((row) => ({
                bucketStart: row.bucketStart,
                learnerConnectedSeconds: Math.max(row.connectedSeconds - row.staffConnectedSeconds, 0),
                staffConnectedSeconds: row.staffConnectedSeconds,
                learnerToStaffRatio:
                    row.staffConnectedSeconds === 0
                        ? null
                        : Math.max(row.connectedSeconds - row.staffConnectedSeconds, 0) / row.staffConnectedSeconds,
            })),
        });
    }

    public async getConnectionQuality(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const hourly = await analyticsRepository.listHourlyActivity(filter);
        const successfulJoins = sum(hourly, "successfulJoinCount");
        const failedJoins = sum(hourly, "failedJoinCount");
        const expiredSessions = sum(hourly, "expiredSessionCount");
        const duplicateSessions = sum(hourly, "duplicateSessionCount");
        const totalJoins = successfulJoins + failedJoins;
        return this.envelope(filter, {
            joinSuccessRate: totalJoins === 0 ? 0 : successfulJoins / totalJoins,
            failedJoinRate: totalJoins === 0 ? 0 : failedJoins / totalJoins,
            expiredSessionCount: expiredSessions,
            duplicateSessionCount: duplicateSessions,
            points: hourly.map(hourlyPoint),
        });
    }

    public async listInsights(filter: AnalyticsDashboardFilter): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const [dashboard, hourly, risks, interventions] = await Promise.all([
            analyticsRepository.getAttendanceDashboard(filter),
            analyticsRepository.listHourlyActivity(filter),
            analyticsRepository.listLearnerRiskSnapshots({ limit: filter.limit, offset: filter.offset }),
            analyticsRepository.listLearnerInterventions({
                status: "open",
                limit: filter.limit,
                offset: filter.offset,
            }),
        ]);
        return this.envelope(filter, { items: buildInsights(dashboard, hourly, risks, interventions) });
    }

    public async getSettings(filter: AnalyticsDashboardFilter): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        const keys = ["attendance_target", "risk_model", "staff_coverage", "technical_alerts", "privacy"];
        const settings = await Promise.all(keys.map((key) => analyticsRepository.getDashboardSetting(key)));
        return this.envelope(filter, {
            items: settings.filter(Boolean),
            defaults: defaultSettings(),
        });
    }

    public async updateSetting(
        key: string,
        value: Record<string, unknown>,
        adminUserUuid?: string
    ): Promise<DashboardSetting | undefined> {
        await analyticsRepository.upsertDashboardSetting({ key, value, updatedBy: adminUserUuid });
        return analyticsRepository.getDashboardSetting(key);
    }

    public async runBackfill(filter: AnalyticsDashboardFilter): Promise<Record<string, unknown>> {
        const timezone = filter.timezone ?? VC_REPORT_TIMEZONE;
        const dailyRows = await analyticsRepository.listDailyAttendance({
            ...filter,
            timezone,
            limit: Math.min(filter.limit || 1000, 5000),
            offset: filter.offset,
        });
        const engagementRows: LearnerDailyEngagement[] = dailyRows.map((row) => ({
            attendanceDate: row.date,
            timezone,
            userUuid: row.userUuid,
            connectedSeconds: row.totalDurationSeconds,
            activeSessionCount: row.sessionsCount,
            successfulJoinCount: row.sessionsCount,
            failedJoinCount: 0,
            duplicateSessionCount: 0,
            interactionCount: 0,
            uniquePeerCount: 0,
            staffInteractionCount: 0,
            mapCount: row.mapCount ?? 0,
            firstConnectedAt: row.firstJoinAt,
            lastDisconnectedAt: row.lastLeaveAt,
            longestSessionSeconds: row.totalDurationSeconds,
            attendanceTargetMet: row.totalDurationSeconds >= DEFAULT_LEARNER_RISK_SETTINGS.minimumDailyMinutes * 60,
            calculatedAt: new Date(),
        }));
        await Promise.all(engagementRows.map((row) => analyticsRepository.upsertLearnerDailyEngagement(row)));

        const riskSettings = await this.getRiskSettings();
        const rowsByUser = groupBy(engagementRows, (row) => row.userUuid);
        const calculatedForDate =
            filter.to?.toISOString().slice(0, 10) ??
            engagementRows.map((row) => row.attendanceDate).sort((a, b) => b.localeCompare(a))[0] ??
            new Date().toISOString().slice(0, 10);
        const risks = Array.from(rowsByUser.entries()).map(([userUuid, rows]) => ({
            id: randomUUID(),
            ...calculateLearnerRisk(userUuid, rows, calculatedForDate, timezone, riskSettings),
        }));
        await Promise.all(risks.map((risk) => analyticsRepository.saveLearnerRiskSnapshot(risk)));

        return {
            status: "completed",
            learnerDailyRows: engagementRows.length,
            riskSnapshots: risks.length,
            calculatedForDate,
            timezone,
        };
    }

    public async listInterventions(
        filter: AnalyticsDashboardFilter
    ): Promise<AnalyticsEnvelope<Record<string, unknown>>> {
        return this.envelope(filter, {
            items: await analyticsRepository.listLearnerInterventions({
                userUuid: filter.userUuid,
                cursusSessionId: filter.cursusSessionId,
                status: filter.userStatus,
                limit: filter.limit,
                offset: filter.offset,
            }),
        });
    }

    public envelope<T>(filter: AnalyticsDashboardFilter, data: T): AnalyticsEnvelope<T> {
        const generatedAt = new Date().toISOString();
        return {
            filters: cleanFilter(filter),
            period: {
                from: filter.from?.toISOString(),
                to: filter.to?.toISOString(),
                timezone: filter.timezone ?? VC_REPORT_TIMEZONE,
            },
            comparisonPeriod: undefined,
            generatedAt,
            dataFreshness: {
                liveDataAt: generatedAt,
                aggregatesUpdatedAt: generatedAt,
            },
            data,
        };
    }

    private async getRiskSettings(): Promise<LearnerRiskSettings> {
        const stored = await analyticsRepository.getDashboardSetting("risk_model");
        if (!stored) {
            return DEFAULT_LEARNER_RISK_SETTINGS;
        }
        return {
            ...DEFAULT_LEARNER_RISK_SETTINGS,
            ...(stored.value as Partial<LearnerRiskSettings>),
            weights: {
                ...DEFAULT_LEARNER_RISK_SETTINGS.weights,
                ...((stored.value.weights as Partial<LearnerRiskSettings["weights"]> | undefined) ?? {}),
            },
            thresholds: {
                ...DEFAULT_LEARNER_RISK_SETTINGS.thresholds,
                ...((stored.value.thresholds as Partial<LearnerRiskSettings["thresholds"]> | undefined) ?? {}),
            },
        };
    }
}

function cleanFilter(filter: AnalyticsDashboardFilter): Record<string, unknown> {
    return Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== undefined));
}

function sum(rows: CampusHourlyActivityAggregate[], key: keyof CampusHourlyActivityAggregate): number {
    return rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
}

function participationRate(rows: CampusHourlyActivityAggregate[]): number {
    const users = sum(rows, "uniqueUsers");
    const interactors = sum(rows, "uniqueInteractors");
    return users === 0 ? 0 : Math.min(interactors / users, 1);
}

function riskDistribution(risks: LearnerRiskSnapshot[]): Record<string, number> {
    return risks.reduce(
        (distribution, risk) => ({ ...distribution, [risk.riskLevel]: (distribution[risk.riskLevel] ?? 0) + 1 }),
        { ...DEFAULT_RISK_DISTRIBUTION }
    );
}

function buildInsights(
    dashboard: AttendanceDashboard,
    hourly: CampusHourlyActivityAggregate[],
    risks: LearnerRiskSnapshot[],
    interventions: LearnerIntervention[]
): Array<Record<string, unknown>> {
    const failedJoins = sum(hourly, "failedJoinCount");
    const successfulJoins = sum(hourly, "successfulJoinCount");
    const totalJoins = failedJoins + successfulJoins;
    const criticalRisks = risks.filter((risk) => risk.riskLevel === "Critical");
    const atRisk = risks.filter((risk) => risk.riskLevel === "At risk");
    const insights: Array<Record<string, unknown>> = [];

    if (criticalRisks.length > 0) {
        insights.push({
            type: "learner_risk",
            severity: "critical",
            title: `${criticalRisks.length} learners are critical risk`,
            description: "Review learner risk explanations and assign follow-up interventions.",
            metricKey: "critical_risk_learners",
            currentValue: criticalRisks.length,
        });
    }
    if (atRisk.length > 0) {
        insights.push({
            type: "learner_risk",
            severity: "warning",
            title: `${atRisk.length} learners are at risk`,
            description: "Learners crossed the configured risk threshold for attendance or engagement.",
            metricKey: "at_risk_learners",
            currentValue: atRisk.length,
        });
    }
    if (totalJoins > 0 && failedJoins / totalJoins > 0.2) {
        insights.push({
            type: "connection_quality",
            severity: "warning",
            title: `Failed joins reached ${Math.round((failedJoins / totalJoins) * 100)}%`,
            description: "Inspect platform quality by map, browser fingerprint and cursus session.",
            metricKey: "failed_join_rate",
            currentValue: failedJoins / totalJoins,
            thresholdValue: 0.2,
        });
    }
    if (interventions.length > 0) {
        insights.push({
            type: "intervention",
            severity: "info",
            title: `${interventions.length} interventions are open`,
            description: "Review outstanding operational follow-ups.",
            metricKey: "open_interventions",
            currentValue: interventions.length,
        });
    }
    if (dashboard.totalInteractions === 0 && dashboard.uniqueAttendees > 0) {
        insights.push({
            type: "community_health",
            severity: "info",
            title: "No peer interactions detected",
            description: "Learners attended during the period, but no interaction events were captured.",
            metricKey: "total_interactions",
            currentValue: 0,
        });
    }

    return insights;
}

function attendanceCellState(row: LearnerDailyEngagement, minimumHours: number): string {
    if (row.connectedSeconds <= 0) return "absent";
    if (row.connectedSeconds < minimumHours * 3600) return "below_target";
    if (row.connectedSeconds >= minimumHours * 7200) return "high_attendance";
    return "target_reached";
}

function hourlyPoint(row: CampusHourlyActivityAggregate): Record<string, unknown> {
    return {
        ...row,
        connectedHours: row.connectedSeconds / 3600,
        failedJoinRate:
            row.successfulJoinCount + row.failedJoinCount === 0
                ? 0
                : row.failedJoinCount / (row.successfulJoinCount + row.failedJoinCount),
        interactionDensity: row.connectedSeconds === 0 ? 0 : row.interactionCount / (row.connectedSeconds / 3600),
    };
}

function cursusPerformance(item: CursusSessionAttendanceSummary): Record<string, unknown> {
    return {
        ...item,
        connectedHoursPerLearner: item.uniqueAttendees === 0 ? 0 : item.connectedHours / item.uniqueAttendees,
        interactionsPerLearnerHour: item.connectedHours === 0 ? 0 : item.interactionCount / item.connectedHours,
    };
}

function mapPerformance(item: MapAttendanceSummary): Record<string, unknown> {
    return {
        ...item,
        interactionsPerLearnerHour: item.connectedHours === 0 ? 0 : item.interactionCount / item.connectedHours,
        averageStayHours: item.sessionCount === 0 ? 0 : item.connectedHours / item.sessionCount,
    };
}

function buildInteractionNetwork(
    events: Array<{ actorUserUuid?: string; targetUserUuid?: string }>
): Record<string, unknown> {
    const nodes = new Map<string, { id: string; degree: number }>();
    const edges = new Map<string, { source: string; target: string; weight: number }>();
    for (const event of events) {
        if (!event.actorUserUuid || !event.targetUserUuid || event.actorUserUuid === event.targetUserUuid) {
            continue;
        }
        const [source, target] = [event.actorUserUuid, event.targetUserUuid].sort();
        nodes.set(source, nodes.get(source) ?? { id: source, degree: 0 });
        nodes.set(target, nodes.get(target) ?? { id: target, degree: 0 });
        const key = `${source}:${target}`;
        const edge = edges.get(key) ?? { source, target, weight: 0 };
        edge.weight += 1;
        edges.set(key, edge);
    }
    for (const edge of edges.values()) {
        nodes.get(edge.source)!.degree += 1;
        nodes.get(edge.target)!.degree += 1;
    }
    return {
        nodes: Array.from(nodes.values()),
        edges: Array.from(edges.values()),
        privacy: {
            labels: "user_uuid",
            emailsIncluded: false,
            aggregatedEdges: true,
        },
    };
}

function defaultSettings(): Record<string, unknown> {
    return {
        attendance_target: { minimumDailyMinutes: 30, expectedWeekdays: [1, 2, 3, 4, 5] },
        risk_model: {
            modelVersion: "v1",
            weights: {
                inactivity: 30,
                lowAttendance: 25,
                decliningTrend: 15,
                socialIsolation: 15,
                shortSessions: 5,
                connectionInstability: 5,
                irregularParticipation: 5,
            },
            thresholds: { watch: 25, atRisk: 50, critical: 75 },
        },
        staff_coverage: { minimumStaffOnline: 1, maximumLearnersPerStaff: 25 },
        technical_alerts: { failedJoinRate: 0.2 },
        privacy: { minimumAggregationSize: 5 },
    };
}

function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
    const grouped = new Map<string, T[]>();
    for (const item of items) {
        const key = keyFn(item);
        grouped.set(key, [...(grouped.get(key) ?? []), item]);
    }
    return grouped;
}

export const admin1122DecisionDashboardService = new Admin1122DecisionDashboardService();
