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
});
