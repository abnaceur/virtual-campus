import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CampusAdminAuditLog, CampusDailyAttendance } from "../../src/pusher/1122/analytics/AnalyticsTypes";

function setAdminApiEnv(): void {
    process.env.SECRET_KEY = "test-secret";
    process.env.API_URL = "back:50051";
    process.env.MAP_STORAGE_API_TOKEN = "map-token";
    process.env.UPLOADER_URL = "http://uploader.test";
    process.env.ICON_URL = "http://icon.test";
    process.env.PUSHER_URL = "http://play.test";
    process.env.FRONT_URL = "http://front.test";
    process.env.ALLOWED_CORS_ORIGIN = "*";
    process.env.ADMIN_API_TOKEN = "admin-api-secret";
    process.env.VC_ADMIN_ENABLED = "true";
    process.env.VC_ANALYTICS_HASH_SECRET = "analytics-secret";
}

function dailyRow(index: number): CampusDailyAttendance {
    const day = String((index % 28) + 1).padStart(2, "0");
    const user = `user-${index}`;
    return {
        date: `2026-07-${day}`,
        timezone: "Asia/Dubai",
        userUuid: user,
        username: user,
        email: `${user}@example.test`,
        displayName: `User ${index}`,
        world: "world-a",
        roomId: "room-a",
        sessionsCount: 1,
        mapCount: 1,
        cursusSessionCount: 1,
        totalDurationSeconds: 60,
        firstJoinAt: new Date(`2026-07-${day}T08:00:00.000Z`),
        lastLeaveAt: new Date(`2026-07-${day}T08:01:00.000Z`),
        activeMinutes: 1,
    };
}

async function withAdminApi(
    repository: Record<string, unknown>,
    callback: (baseUrl: string) => Promise<void>
): Promise<void> {
    vi.resetModules();
    setAdminApiEnv();
    vi.doMock("../../src/pusher/1122/db/Database", () => ({
        analyticsRepository: repository,
        campusAnalyticsDatabase: { getRepository: () => repository, isEnabled: () => true },
    }));
    vi.doMock("../../src/pusher/1122/tags/UserTagService", () => ({
        userTagService: {
            assignTag: vi.fn(),
            createTag: vi.fn(),
            deleteTag: vi.fn(),
            getAllTags: vi.fn(async () => []),
            getAvailableTags: vi.fn(async () => []),
            getEffectiveTags: vi.fn(async () => []),
            getTag: vi.fn(),
            revokeTag: vi.fn(),
            syncLiveVisualTagForUser: vi.fn(),
            updateTag: vi.fn(),
        },
    }));

    const { Admin1122Controller } = await import("../../src/pusher/1122/admin/Admin1122Controller");
    const app = express();
    new Admin1122Controller(app);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
        await callback(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    } finally {
        await new Promise((resolve) => server.close(resolve));
        vi.doUnmock("../../src/pusher/1122/db/Database");
        vi.doUnmock("../../src/pusher/1122/tags/UserTagService");
    }
}

describe("1122 admin API", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("requires the configured bearer token for admin routes", async () => {
        const repository = {
            listAuditLogs: vi.fn(async () => []),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const unauthorized = await fetch(`${baseUrl}/api/1122/admin/audit-logs`);
            expect(unauthorized.status).toBe(401);
            await expect(unauthorized.json()).resolves.toEqual({ error: "Unauthorized" });

            const authorized = await fetch(`${baseUrl}/api/1122/admin/audit-logs`, {
                headers: { authorization: "Bearer admin-api-secret" },
            });
            expect(authorized.status).toBe(200);
            await expect(authorized.json()).resolves.toEqual({ items: [] });
        });
    }, 15_000);

    it("streams attendance CSV exports beyond 10,000 rows and audits the actual row count", async () => {
        const auditLogs: CampusAdminAuditLog[] = [];
        const repository = {
            async *streamAttendanceReport(): AsyncIterable<CampusDailyAttendance> {
                for (let index = 0; index < 10_005; index += 1) {
                    yield dailyRow(index);
                }
            },
            streamAttendanceSessions: async function* () {
                return;
            },
            addAuditLog: vi.fn(async (log: CampusAdminAuditLog) => {
                auditLogs.push(log);
            }),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const response = await fetch(
                `${baseUrl}/api/1122/admin/attendance/export?format=csv&from=2026-07-01&to=2026-07-31`,
                {
                    headers: {
                        authorization: "Bearer admin-api-secret",
                        "x-admin-user": "admin-1",
                        "x-admin-email": "admin@example.test",
                    },
                }
            );
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toContain("text/csv");
            const csv = await response.text();
            const lines = csv.trimEnd().split("\n");
            expect(lines).toHaveLength(10_006);
            expect(lines[0]).toContain("username");
            expect(lines.at(-1)).toContain('"user-10004"');
            expect(repository.addAuditLog).toHaveBeenCalledTimes(1);
            expect(auditLogs[0]).toMatchObject({
                action: "ATTENDANCE_EXPORT",
                adminUserUuid: "admin-1",
                adminEmail: "admin@example.test",
                after: expect.objectContaining({ format: "csv", rowCount: 10_005 }),
            });
        });
    }, 15_000);

    it("returns JSON errors for attendance dashboard failures instead of Express HTML", async () => {
        const repository = {
            getAttendanceDashboard: vi.fn(async () => {
                throw new Error('error: column "concurrent" does not exist');
            }),
        };
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

        try {
            await withAdminApi(repository, async (baseUrl) => {
                const response = await fetch(`${baseUrl}/api/1122/admin/attendance/dashboard`, {
                    headers: { authorization: "Bearer admin-api-secret" },
                });
                expect(response.status).toBe(500);
                expect(response.headers.get("content-type")).toContain("application/json");
                const text = await response.text();
                expect(text).not.toContain("<!DOCTYPE html>");
                expect(JSON.parse(text)).toEqual({ error: "CAMPUS_ADMIN_API_ERROR" });
            });
        } finally {
            consoleError.mockRestore();
        }
    }, 15_000);

    it("serves decision analytics overview with the standard response envelope", async () => {
        const repository = {
            getAttendanceDashboard: vi.fn(async () => ({
                uniqueAttendees: 4,
                connectedHours: 12,
                activeUsersNow: 2,
                attendanceDays: 1,
                averageHoursPerAttendee: 3,
                medianHoursPerAttendee: 2.5,
                peakConcurrentUsers: 3,
                totalSessions: 5,
                totalInteractions: 8,
                dailyTrend: [
                    {
                        date: "2026-07-10",
                        uniqueAttendees: 4,
                        connectedSeconds: 43_200,
                        sessions: 5,
                        interactions: 8,
                    },
                ],
                maps: [
                    {
                        campusMapId: 1,
                        mapSlug: "main",
                        uniqueAttendees: 4,
                        activeUsersNow: 2,
                        connectedSeconds: 43_200,
                        connectedHours: 12,
                        sessionCount: 5,
                        averageHoursPerAttendee: 3,
                        interactionCount: 8,
                    },
                ],
                cursusSessions: [
                    {
                        cursusSessionId: 10,
                        cursusSessionName: "Session A",
                        uniqueAttendees: 4,
                        activeUsersNow: 2,
                        connectedSeconds: 43_200,
                        connectedHours: 12,
                        averageDailyAttendance: 4,
                        sessionCount: 5,
                        interactionCount: 8,
                    },
                ],
                topUsers: [],
                activityTimeline: [],
            })),
            listHourlyActivity: vi.fn(async () => [
                {
                    bucketStart: new Date("2026-07-10T08:00:00.000Z"),
                    timezone: "Asia/Dubai",
                    uniqueUsers: 4,
                    peakConcurrentUsers: 3,
                    connectedSeconds: 3600,
                    sessionCount: 5,
                    successfulJoinCount: 4,
                    failedJoinCount: 1,
                    expiredSessionCount: 0,
                    duplicateSessionCount: 1,
                    interactionCount: 8,
                    uniqueInteractors: 3,
                    staffConnectedSeconds: 1200,
                },
            ]),
            listLearnerRiskSnapshots: vi.fn(async () => [
                {
                    id: "risk-1",
                    calculatedForDate: "2026-07-10",
                    timezone: "Asia/Dubai",
                    userUuid: "learner-1",
                    riskScore: 80,
                    riskLevel: "Critical",
                    riskFactors: { inactivity: 30 },
                    metrics: {},
                    modelVersion: "v1",
                },
            ]),
            listLearnerInterventions: vi.fn(async () => []),
            getLiveSessions: vi.fn(async () => [
                { tags: ["learner"], staffBadgeEnabled: false },
                { tags: ["staff"], staffBadgeEnabled: true },
            ]),
            countAssignedLearners: vi.fn(async () => 5),
            listLearnerDailyEngagement: vi.fn(async () => [
                { userUuid: "learner-1", attendanceTargetMet: true },
                { userUuid: "learner-2", attendanceTargetMet: true },
            ]),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const response = await fetch(
                `${baseUrl}/api/1122/admin/analytics/overview?from=2026-07-10&to=2026-07-11&timezone=Asia/Dubai`,
                { headers: { authorization: "Bearer admin-api-secret" } }
            );
            expect(response.status).toBe(200);
            const body = await response.json();
            expect(body).toMatchObject({
                period: { timezone: "Asia/Dubai" },
                data: {
                    kpis: {
                        activeLearnersNow: 1,
                        activeStaffAndMentorsNow: 1,
                        uniqueLearnersToday: 4,
                        attendanceRateToday: 0.4,
                        failedJoinRate: 0.2,
                    },
                    engagementHealthDistribution: { Critical: 1 },
                    dataQuality: { assignedLearnerRosterAvailable: true, assignedLearnerCount: 5 },
                },
            });
            expect(body.generatedAt).toEqual(expect.any(String));
            expect(body.data.requiresAttention[0]).toMatchObject({ type: "learner_risk" });
        });
    }, 15_000);

    it("rejects invalid decision analytics date ranges", async () => {
        await withAdminApi({}, async (baseUrl) => {
            const response = await fetch(`${baseUrl}/api/1122/admin/analytics/overview?from=2026-07-11&to=2026-07-10`, {
                headers: { authorization: "Bearer admin-api-secret" },
            });
            expect(response.status).toBe(400);
            await expect(response.json()).resolves.toEqual({ error: "INVALID_DATE_RANGE" });
        });
    }, 15_000);

    it("audits decision dashboard setting updates", async () => {
        const auditLogs: CampusAdminAuditLog[] = [];
        const settings = new Map<string, { key: string; value: Record<string, unknown>; updatedAt: Date }>();
        const repository = {
            getDashboardSetting: vi.fn(async (key: string) => settings.get(key)),
            upsertDashboardSetting: vi.fn(async (setting: { key: string; value: Record<string, unknown> }) => {
                settings.set(setting.key, { ...setting, updatedAt: new Date("2026-07-10T08:00:00.000Z") });
            }),
            addAuditLog: vi.fn(async (log: CampusAdminAuditLog) => auditLogs.push(log)),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const response = await fetch(`${baseUrl}/api/1122/admin/analytics/settings`, {
                method: "PUT",
                headers: {
                    authorization: "Bearer admin-api-secret",
                    "content-type": "application/json",
                    "x-admin-user": "admin-1",
                },
                body: JSON.stringify({ key: "risk_model", value: { inactivityDays: 3 } }),
            });
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toMatchObject({
                key: "risk_model",
                value: { inactivityDays: 3 },
            });
            expect(auditLogs[0]).toMatchObject({
                action: "DASHBOARD_SETTING_UPDATE",
                targetType: "dashboard_setting",
                targetId: "risk_model",
                adminUserUuid: "admin-1",
            });
        });
    }, 15_000);

    it("creates and audits learner interventions", async () => {
        const auditLogs: CampusAdminAuditLog[] = [];
        const interventions: Record<string, unknown>[] = [];
        const repository = {
            createLearnerIntervention: vi.fn(async (intervention: Record<string, unknown>) => {
                interventions.push(intervention);
            }),
            addAuditLog: vi.fn(async (log: CampusAdminAuditLog) => auditLogs.push(log)),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const response = await fetch(`${baseUrl}/api/1122/admin/analytics/interventions`, {
                method: "POST",
                headers: {
                    authorization: "Bearer admin-api-secret",
                    "content-type": "application/json",
                    "x-admin-user": "admin-1",
                },
                body: JSON.stringify({
                    userUuid: "learner-1",
                    interventionType: "attendance follow-up",
                    priority: "high",
                    note: "Call learner",
                }),
            });
            expect(response.status).toBe(201);
            const body = await response.json();
            expect(body).toMatchObject({
                userUuid: "learner-1",
                interventionType: "attendance follow-up",
                status: "open",
                priority: "high",
                createdBy: "admin-1",
            });
            expect(body.id).toEqual(expect.any(String));
            expect(interventions).toHaveLength(1);
            expect(auditLogs[0]).toMatchObject({
                action: "LEARNER_INTERVENTION_CREATE",
                targetType: "learner_intervention",
                adminUserUuid: "admin-1",
            });
        });
    }, 15_000);

    it("backfills learner engagement and risk snapshots from attendance daily rows", async () => {
        const auditLogs: CampusAdminAuditLog[] = [];
        const engagementRows: Record<string, unknown>[] = [];
        const riskRows: Record<string, unknown>[] = [];
        const repository = {
            listDailyAttendance: vi.fn(async () => [
                {
                    ...dailyRow(1),
                    date: "2026-07-10",
                    userUuid: "learner-1",
                    totalDurationSeconds: 0,
                    sessionsCount: 0,
                },
            ]),
            upsertLearnerDailyEngagement: vi.fn(async (row: Record<string, unknown>) => {
                engagementRows.push(row);
            }),
            getDashboardSetting: vi.fn(async () => undefined),
            saveLearnerRiskSnapshot: vi.fn(async (row: Record<string, unknown>) => {
                riskRows.push(row);
            }),
            addAuditLog: vi.fn(async (log: CampusAdminAuditLog) => auditLogs.push(log)),
        };

        await withAdminApi(repository, async (baseUrl) => {
            const response = await fetch(
                `${baseUrl}/api/1122/admin/analytics/backfill?from=2026-07-10&to=2026-07-10&timezone=Asia/Dubai`,
                {
                    method: "POST",
                    headers: {
                        authorization: "Bearer admin-api-secret",
                        "x-admin-user": "admin-1",
                    },
                }
            );
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toMatchObject({
                status: "completed",
                learnerDailyRows: 1,
                riskSnapshots: 1,
                calculatedForDate: "2026-07-10",
            });
            expect(engagementRows[0]).toMatchObject({
                userUuid: "learner-1",
                attendanceDate: "2026-07-10",
                connectedSeconds: 0,
            });
            expect(riskRows[0]).toMatchObject({
                userUuid: "learner-1",
                riskLevel: "At risk",
                riskFactors: { inactivity: 30, lowAttendance: 25 },
            });
            expect(auditLogs[0]).toMatchObject({
                action: "DASHBOARD_BACKFILL_REQUEST",
                adminUserUuid: "admin-1",
            });
        });
    }, 15_000);
});
