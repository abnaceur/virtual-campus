import type { Application, Request } from "express";
import express from "express";
import { analyticsRepository } from "../db/Database";
import { userTagService } from "../tags/UserTagService";
import { socketManager } from "../../services/SocketManager";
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

        router.post("/users/:userUuid/tags", async (req, res, next) => {
            try {
                const tag = req.body?.tag;
                if (typeof tag !== "string") {
                    res.status(400).json({ error: "Missing tag" });
                    return;
                }
                await userTagService.assignTag(req.params.userUuid, tag, req.header("x-admin-user") ?? undefined);
                if (tag === "staff") {
                    socketManager.emitStaffBadgeLiveUpdate(req.params.userUuid, true);
                }
                res.status(204).send();
            } catch (error) {
                next(error);
            }
        });

        router.delete("/users/:userUuid/tags/:tag", async (req, res, next) => {
            try {
                await userTagService.revokeTag(
                    req.params.userUuid,
                    req.params.tag,
                    req.header("x-admin-user") ?? undefined
                );
                if (req.params.tag === "staff") {
                    socketManager.emitStaffBadgeLiveUpdate(req.params.userUuid, false);
                }
                res.status(204).send();
            } catch (error) {
                next(error);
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

        router.get("/attendance/daily", async (req, res, next) => {
            try {
                res.json({
                    items: await analyticsRepository.listDailyAttendance({
                        from: parseDate(req.query.from),
                        to: parseDate(req.query.to),
                        userUuid: typeof req.query.userUuid === "string" ? req.query.userUuid : undefined,
                        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                        world: typeof req.query.world === "string" ? req.query.world : undefined,
                        ...paging(req),
                    }),
                });
            } catch (error) {
                next(error);
            }
        });

        router.get("/attendance/export", async (req, res, next) => {
            try {
                const rows = await analyticsRepository.listDailyAttendance({
                    from: parseDate(req.query.from),
                    to: parseDate(req.query.to),
                    userUuid: typeof req.query.userUuid === "string" ? req.query.userUuid : undefined,
                    roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
                    world: typeof req.query.world === "string" ? req.query.world : undefined,
                    limit: 10000,
                    offset: 0,
                });
                res.header("content-type", "text/csv");
                res.attachment("virtual-campus-attendance.csv");
                res.send(admin1122ExportService.attendanceDailyToCsv(rows));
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

        app.use("/api/1122/admin", router);
    }
}
