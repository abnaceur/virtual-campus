import type { NextFunction, Request, Response } from "express";
import { ADMIN_API_TOKEN, VC_ADMIN_ENABLED } from "../../enums/EnvironmentVariable";

export function admin1122AuthMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!VC_ADMIN_ENABLED) {
        res.status(404).json({ error: "1122 admin API disabled" });
        return;
    }

    if (!ADMIN_API_TOKEN) {
        next();
        return;
    }

    const authorization = req.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined;
    if (token !== ADMIN_API_TOKEN) {
        res.status(401).json({ error: "Unauthorized" });
        return;
    }
    next();
}
