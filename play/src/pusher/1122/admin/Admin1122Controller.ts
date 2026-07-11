import { once } from "events";
import type { Application, NextFunction, Request, Response } from "express";
import express from "express";
import { analyticsRepository } from "../db/Database";
import { userTagService } from "../tags/UserTagService";
import type { CampusTagDefinition } from "../analytics/AnalyticsTypes";
import { admin1122DashboardService } from "./Admin1122DashboardService";
import { admin1122ExportService } from "./Admin1122ExportService";
import { admin1122AuthMiddleware } from "./Admin1122AuthMiddleware";

function parseDate(value: unknown): Date | undefined {
    if (typeof value !== "string" || value.length === 0) {
        return undefined;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function paging(req: Request): { limit: number; offset: number } {
    const limit = Math.min(Number(req.query.limit ?? 100), 500);
    const offset = Math.max(Number(req.query.offset ?? 0), 0);
    return {
        limit: Number.isFinite(limit) ? limit : 100,
        offset: Number.isFinite(offset) ? offset : 0,
    };
}

function parseNumber(value: unknown): number | undefined {
    if (typeof value !== "string" || value.length === 0) {
        return undefined;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

async function writeResponseChunk(res: Response, chunk: string | Buffer): Promise<void> {
    if (!res.write(chunk)) {
        await once(res, "drain");
    }
}

function attendanceFilter(req: Request) {
    return {
        from: parseDate(req.query.from),
        to: parseDate(req.query.to),
        userUuid: typeof req.query.userUuid === "string" ? req.query.userUuid : undefined,
        username: typeof req.query.username === "string" ? req.query.username : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
        world: typeof req.query.world === "string" ? req.query.world : undefined,
        timezone: typeof req.query.timezone === "string" ? req.query.timezone : undefined,
        campusMapId: parseNumber(req.query.mapId ?? req.query.campusMapId),
        mapSlug: typeof req.query.mapSlug === "string" ? req.query.mapSlug : undefined,
        cursusId: parseNumber(req.query.cursusId),
        cursusSessionId: parseNumber(req.query.cursusSessionId),
        minimumHours: parseNumber(req.query.minimumHours),
        onlineOnly: req.query.onlineOnly === "true",
        ...paging(req),
    };
}

function handleAdminApiError(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error("1122 admin API error:", message);
    res.status(500).json({ error: "CAMPUS_ADMIN_API_ERROR" });
}

export class Admin1122Controller {
    public constructor(app: Application) {
        const router = express.Router();
        router.use(admin1122AuthMiddleware);

        router.get("/dashboard/summary", async (req, res, next) => {
            try {
                res.json(
                    await admin1122DashboardService.getSummary({
                        from: parseDate(req.query.from),
                        to: parseDate(req.query.to),
                        world: typeof req.query.world === "string" ? req.query.world : undefined,
                        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                    })
                );
            } catch (error) {
                next(error);
            }
        });

        router.get("/tags", async (_req, res, next) => {
            try {
                res.json({ items: await userTagService.getAllTags() });
            } catch (error) {
                next(error);
            }
        });

        router.post("/tags", async (req, res, next) => {
            try {
                const tag = await userTagService.createTag(
                    this.parseTagDefinition(req.body),
                    req.header("x-admin-user") ?? undefined
                );
                res.status(201).json(tag);
            } catch (error) {
                this.handleTagError(error, res, next);
            }
        });

        router.patch("/tags/:slug", async (req, res, next) => {
            try {
                const { before, after } = await userTagService.updateTag(
                    req.params.slug,
                    this.parseTagPatch(req.body),
                    req.header("x-admin-user") ?? undefined
                );
                if (this.shouldRefreshVisualTagAssignments(before, after)) {
                    await this.refreshLiveVisualTagAssignments(req.params.slug);
                }
                res.json(after);
            } catch (error) {
                this.handleTagError(error, res, next);
            }
        });

        router.delete("/tags/:slug", async (req, res, next) => {
            try {
                const before = await userTagService.getTag(req.params.slug);
                await userTagService.deleteTag(req.params.slug, req.header("x-admin-user") ?? undefined);
                if (before?.visualBadgeEnabled) {
                    await this.refreshLiveVisualTagAssignments(req.params.slug);
                }
                res.status(204).send();
            } catch (error) {
                this.handleTagError(error, res, next);
            }
        });

        router.get("/live-users", async (_req, res, next) => {
            try {
                const sessions = await analyticsRepository.getLiveSessions();
                res.json({
                    items: sessions.map((session) => ({
                        sessionId: session.sessionId,
                        userUuid: session.userUuid,
                        displayName: session.displayName,
                        email: session.email,
                        tags: session.tags,
                        staffBadgeEnabled: session.staffBadgeEnabled,
                        roomId: session.roomId,
                        roomName: session.roomName,
                        world: session.world,
                        joinedAt: session.startedAt,
                        currentDurationSeconds: Math.floor((Date.now() - session.startedAt.getTime()) / 1000),
                        cameraState: session.lastCameraState,
                        microphoneState: session.lastMicrophoneState,
                        availabilityStatus: session.availabilityStatus,
                        lastSeenAt: session.lastSeenAt,
                        position: session.position,
                    })),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/users", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listUsers({
                        search: typeof req.query.search === "string" ? req.query.search : undefined,
                        tag: typeof req.query.tag === "string" ? req.query.tag : undefined,
                        staffOnly: req.query.staffOnly === "true",
                        onlineOnly: req.query.onlineOnly === "true",
                        ...paging(req),
                    }),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/users/:userUuid", async (req, res, next) => {
            try {
                const user = await analyticsRepository.getUser(req.params.userUuid);
                if (!user) {
                    res.status(404).json({ error: "User not found" });
                    return;
                }
                const sessions = await analyticsRepository.listSessions({
                    userUuid: req.params.userUuid,
                    limit: 20,
                    offset: 0,
                });
                const interactions = await analyticsRepository.listInteractionEvents({
                    actorUserUuid: req.params.userUuid,
                    limit: 50,
                    offset: 0,
                });
                res.json({
                    user,
                    tags: await analyticsRepository.getActiveTags(req.params.userUuid),
                    recentSessions: sessions,
                    recentInteractions: interactions,
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/users/:userUuid/tags", async (req, res, next) => {
            try {
                const adminTags = await analyticsRepository.getActiveTags(req.params.userUuid);
                const effectiveTags = await userTagService.getEffectiveTags(req.params.userUuid, []);
                res.json({ adminTags, effectiveTags });
            } catch (error) {
                next(error);
            }
        });

        router.post("/users/:userUuid/tags", async (req, res, next) => {
            try {
                const tag = req.body?.tag;
                if (typeof tag !== "string") {
                    res.status(400).json({ error: "Missing tag" });
                    return;
                }
                await userTagService.assignTag(req.params.userUuid, tag, req.header("x-admin-user") ?? undefined);
                res.status(204).send();
            } catch (error) {
                this.handleTagError(error, res, next);
            }
        });

        router.delete("/users/:userUuid/tags/:tag", async (req, res, next) => {
            try {
                await userTagService.revokeTag(
                    req.params.userUuid,
                    req.params.tag,
                    req.header("x-admin-user") ?? undefined
                );
                res.status(204).send();
            } catch (error) {
                this.handleTagError(error, res, next);
            }
        });

        router.get("/attendance/sessions", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listSessions({
                        from: parseDate(req.query.from),
                        to: parseDate(req.query.to),
                        userUuid: typeof req.query.userUuid === "string" ? req.query.userUuid : undefined,
                        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                        world: typeof req.query.world === "string" ? req.query.world : undefined,
                        activeOnly: req.query.activeOnly === "true",
                        ...paging(req),
                    }),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users", async (req, res, next) => {
            try {
                const result = await analyticsRepository.listUserAttendanceSummaries(attendanceFilter(req));
                res.json({
                    ...result,
                    items: result.items.map((item) => ({
                        ...item,
                        userId: item.userUuid,
                        attendanceDays: item.daysAttended,
                        totalDurationSeconds: item.totalConnectedSeconds,
                        firstConnectionAt: item.firstAttendanceAt,
                        lastActivityAt: item.lastAttendanceAt,
                    })),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users/:userUuid", async (req, res, next) => {
            try {
                const timezone = typeof req.query.timezone === "string" ? req.query.timezone : "Asia/Dubai";
                const user = await analyticsRepository.getUser(req.params.userUuid);
                const [summary, days, sessions] = await Promise.all([
                    analyticsRepository.listUserAttendanceSummaries({
                        ...attendanceFilter(req),
                        userUuid: req.params.userUuid,
                        timezone,
                        limit: 1,
                        offset: 0,
                    }),
                    analyticsRepository.listDailyAttendance({
                        ...attendanceFilter(req),
                        userUuid: req.params.userUuid,
                        timezone,
                        limit: 1000,
                        offset: 0,
                    }),
                    analyticsRepository.listSessions({
                        userUuid: req.params.userUuid,
                        limit: 1000,
                        offset: 0,
                    }),
                ]);
                const totalDurationSeconds = days.reduce((sum, day) => sum + day.totalDurationSeconds, 0);
                res.json({
                    user: user
                        ? { ...user, userId: user.userUuid }
                        : { userId: req.params.userUuid, userUuid: req.params.userUuid },
                    summary: summary.items[0] ?? null,
                    totalDurationSeconds,
                    days,
                    sessions,
                    maps: Array.from(
                        new Set(sessions.map((session) => session.mapSlug ?? session.mapName ?? session.roomId))
                    ),
                    cursusSession: user?.cursusSessionId
                        ? { cursusSessionId: user.cursusSessionId, cursusSessionName: user.cursusSessionName }
                        : undefined,
                    firstAttendanceAt: summary.items[0]?.firstAttendanceAt,
                    lastAttendanceAt: summary.items[0]?.lastAttendanceAt,
                    hasActiveSession: sessions.some((session) => !session.endedAt),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users/:userUuid/days", async (req, res, next) => {
            try {
                res.json(
                    await analyticsRepository.listDailyAttendance({
                        ...attendanceFilter(req),
                        userUuid: req.params.userUuid,
                        timezone: typeof req.query.timezone === "string" ? req.query.timezone : "Asia/Dubai",
                    })
                );
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users/:userUuid/sessions", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listSessions({
                        ...attendanceFilter(req),
                        userUuid: req.params.userUuid,
                    }),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users/:userUuid/calendar", async (req, res, next) => {
            try {
                const month =
                    typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month)
                        ? req.query.month
                        : new Date().toISOString().slice(0, 7);
                res.json(
                    await analyticsRepository.getUserAttendanceCalendar({
                        userUuid: req.params.userUuid,
                        month,
                        timezone: typeof req.query.timezone === "string" ? req.query.timezone : "Asia/Dubai",
                        campusMapId: parseNumber(req.query.mapId ?? req.query.campusMapId),
                        mapSlug: typeof req.query.mapSlug === "string" ? req.query.mapSlug : undefined,
                        cursusId: parseNumber(req.query.cursusId),
                        cursusSessionId: parseNumber(req.query.cursusSessionId),
                    })
                );
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/users/:userUuid/days/:date", async (req, res, next) => {
            try {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) {
                    res.status(400).json({ error: "Invalid date" });
                    return;
                }
                res.json(
                    await analyticsRepository.getUserAttendanceDay({
                        userUuid: req.params.userUuid,
                        date: req.params.date,
                        timezone: typeof req.query.timezone === "string" ? req.query.timezone : "Asia/Dubai",
                        campusMapId: parseNumber(req.query.mapId ?? req.query.campusMapId),
                        mapSlug: typeof req.query.mapSlug === "string" ? req.query.mapSlug : undefined,
                        cursusId: parseNumber(req.query.cursusId),
                        cursusSessionId: parseNumber(req.query.cursusSessionId),
                    })
                );
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/dashboard", async (req, res, next) => {
            try {
                res.json(await analyticsRepository.getAttendanceDashboard(attendanceFilter(req)));
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/dashboard/maps", async (req, res, next) => {
            try {
                res.json({ items: await analyticsRepository.getAttendanceByMap(attendanceFilter(req)) });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/dashboard/cursus-sessions", async (req, res, next) => {
            try {
                res.json({ items: await analyticsRepository.getAttendanceByCursusSession(attendanceFilter(req)) });
            } catch (error) {
                next(error);
            }
        });

        router.post("/attendance/reconcile-stale", async (_req, res, next) => {
            try {
                res.json({ finalized: await analyticsRepository.finalizeStaleSessions(new Date()) });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/daily", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listDailyAttendance(attendanceFilter(req)),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/export", async (req, res, next) => {
            try {
                const format = req.query.format === "xlsx" ? "xlsx" : "csv";
                const timezone = typeof req.query.timezone === "string" ? req.query.timezone : "Asia/Dubai";
                const baseFilter = {
                    from: parseDate(req.query.from),
                    to: parseDate(req.query.to),
                    userUuid: typeof req.query.userUuid === "string" ? req.query.userUuid : undefined,
                    username: typeof req.query.username === "string" ? req.query.username : undefined,
                    search: typeof req.query.search === "string" ? req.query.search : undefined,
                    roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                    world: typeof req.query.world === "string" ? req.query.world : undefined,
                    campusMapId: parseNumber(req.query.mapId ?? req.query.campusMapId),
                    mapSlug: typeof req.query.mapSlug === "string" ? req.query.mapSlug : undefined,
                    cursusId: parseNumber(req.query.cursusId),
                    cursusSessionId: parseNumber(req.query.cursusSessionId),
                    timezone,
                };
                const startedAt = Date.now();
                const fromName = typeof req.query.from === "string" && req.query.from ? req.query.from : "all";
                const toName = typeof req.query.to === "string" && req.query.to ? req.query.to : "all";
                const filename = `1122-attendance-${fromName}-to-${toName}.${format}`;
                let rowCount = 0;
                const rows = analyticsRepository.streamAttendanceReport(baseFilter);
                const sessionRows = analyticsRepository.streamAttendanceSessions(baseFilter);
                if (format === "xlsx") {
                    const generatedAt = new Date();
                    res.header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
                    res.attachment(filename);
                    const report = await admin1122ExportService.writeAttendanceDailyXlsx(
                        rows,
                        sessionRows,
                        {
                            timezone,
                            generatedAt,
                        },
                        res
                    );
                    rowCount = report.rowCount;
                    await analyticsRepository.addAuditLog({
                        adminUserUuid: req.header("x-admin-user") ?? undefined,
                        adminEmail: req.header("x-admin-email") ?? undefined,
                        action: "ATTENDANCE_EXPORT",
                        targetType: "attendance_report",
                        targetId: filename,
                        after: {
                            filters: baseFilter,
                            format,
                            rowCount,
                            generationMs: Date.now() - startedAt,
                        },
                        createdAt: new Date(),
                    });
                    res.end();
                    return;
                }

                res.header("content-type", "text/csv");
                res.attachment(filename);
                await writeResponseChunk(res, `${admin1122ExportService.attendanceDailyCsvHeader}\n`);
                for await (const row of rows) {
                    await writeResponseChunk(res, `${admin1122ExportService.attendanceDailyToCsvRow(row)}\n`);
                    rowCount += 1;
                }
                await analyticsRepository.addAuditLog({
                    adminUserUuid: req.header("x-admin-user") ?? undefined,
                    adminEmail: req.header("x-admin-email") ?? undefined,
                    action: "ATTENDANCE_EXPORT",
                    targetType: "attendance_report",
                    targetId: filename,
                    after: {
                        filters: baseFilter,
                        format,
                        rowCount,
                        generationMs: Date.now() - startedAt,
                    },
                    createdAt: new Date(),
                });
                res.end();
            } catch (error) {
                next(error);
            }
        });

        router.get("/interactions", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listInteractionEvents({
                        from: parseDate(req.query.from),
                        to: parseDate(req.query.to),
                        eventCategory:
                            typeof req.query.eventCategory === "string" ? req.query.eventCategory : undefined,
                        eventType: typeof req.query.eventType === "string" ? req.query.eventType : undefined,
                        actorUserUuid:
                            typeof req.query.actorUserUuid === "string" ? req.query.actorUserUuid : undefined,
                        targetUserUuid:
                            typeof req.query.targetUserUuid === "string" ? req.query.targetUserUuid : undefined,
                        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                        world: typeof req.query.world === "string" ? req.query.world : undefined,
                        ...paging(req),
                    }),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/interactions/summary", async (req, res, next) => {
            try {
                const summary = await admin1122DashboardService.getSummary({
                    from: parseDate(req.query.from),
                    to: parseDate(req.query.to),
                    world: typeof req.query.world === "string" ? req.query.world : undefined,
                    roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                });
                res.json({ topInteractions: summary.topInteractions });
            } catch (error) {
                next(error);
            }
        });

        router.get("/audit-logs", async (req, res, next) => {
            try {
                res.json({ items: await analyticsRepository.listAuditLogs(paging(req)) });
            } catch (error) {
                next(error);
            }
        });

        router.use(handleAdminApiError);
        app.use("/api/1122/admin", router);
    }

    private parseTagDefinition(
        input: unknown
    ): Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount"> {
        const body = (input ?? {}) as Record<string, unknown>;
        return {
            slug: typeof body.slug === "string" ? body.slug.trim() : "",
            label: typeof body.label === "string" ? body.label.trim() : "",
            description: typeof body.description === "string" ? body.description : undefined,
            category: typeof body.category === "string" ? body.category.trim() : "",
            color: typeof body.color === "string" ? body.color.trim() : "",
            textColor: typeof body.textColor === "string" ? body.textColor.trim() : "",
            visualBadgeEnabled: body.visualBadgeEnabled === true,
            system: body.system === true,
            active: body.active !== false,
            sortOrder: Number(body.sortOrder ?? 0),
            createdAt: undefined,
            updatedAt: undefined,
        };
    }

    private parseTagPatch(
        input: unknown
    ): Partial<Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount" | "slug">> {
        const body = (input ?? {}) as Record<string, unknown>;
        return {
            label: typeof body.label === "string" ? body.label : undefined,
            description: typeof body.description === "string" ? body.description : undefined,
            category: typeof body.category === "string" ? body.category : undefined,
            color: typeof body.color === "string" ? body.color : undefined,
            textColor: typeof body.textColor === "string" ? body.textColor : undefined,
            visualBadgeEnabled: typeof body.visualBadgeEnabled === "boolean" ? body.visualBadgeEnabled : undefined,
            active: typeof body.active === "boolean" ? body.active : undefined,
            sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : undefined,
        };
    }

    private handleTagError(error: unknown, res: express.Response, next: express.NextFunction): void {
        if (error instanceof Error) {
            const code = error.message;
            if (["TAG_NOT_FOUND", "TAG_NOT_ASSIGNED"].includes(code)) {
                res.status(404).json({ error: code });
                return;
            }
            if (
                [
                    "TAG_INACTIVE",
                    "TAG_ALREADY_ASSIGNED",
                    "SYSTEM_TAG_CANNOT_BE_DELETED",
                    "INVALID_TAG_SLUG",
                    "INVALID_COLOR",
                    "TAG_ALREADY_EXISTS",
                    "TAG_LABEL_REQUIRED",
                    "TAG_CATEGORY_REQUIRED",
                ].includes(code)
            ) {
                res.status(400).json({ error: code });
                return;
            }
        }
        next(error);
    }

    private async refreshLiveVisualTagAssignments(slug: string): Promise<void> {
        const liveSessions = await analyticsRepository.getLiveSessions();
        const affectedUsers = new Set(
            liveSessions.filter((session) => session.tags.includes(slug)).map((session) => session.userUuid)
        );
        await Promise.all(
            Array.from(affectedUsers).map(async (userUuid) => userTagService.syncLiveVisualTagForUser(userUuid, slug))
        );
    }

    private shouldRefreshVisualTagAssignments(before: CampusTagDefinition, after: CampusTagDefinition): boolean {
        if (before.visualBadgeEnabled !== after.visualBadgeEnabled) {
            return true;
        }
        if (!before.visualBadgeEnabled && !after.visualBadgeEnabled) {
            return false;
        }
        return (
            before.active !== after.active ||
            before.label !== after.label ||
            before.color !== after.color ||
            before.textColor !== after.textColor ||
            before.sortOrder !== after.sortOrder
        );
    }
}
