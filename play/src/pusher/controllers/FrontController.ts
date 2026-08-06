import fs from "fs";
import type { Request, Response, Application } from "express";
import Mustache from "mustache";
import axios from "axios";
import { uuid } from "stanza/Utils";
import * as Sentry from "@sentry/node";
import { z } from "zod";
import Debug from "debug";
import { MetaTagsBuilder } from "../services/MetaTagsBuilder";
import { adminService } from "../services/AdminService";
import { getStringPalette, wrapWithStyleTag } from "../services/GenerateCustomColors";
import { notWaHost } from "../middlewares/NotWaHost";
import { version } from "../../../package.json";
import {
    FRONT_ENVIRONMENT_VARIABLES,
    VITE_URL,
    LOGROCKET_ID,
    AUTOLOGIN_URL,
    GOOGLE_DRIVE_PICKER_CLIENT_ID,
    START_ROOM_URL,
    ADMIN_API_TOKEN,
    ADMIN_API_URL,
} from "../enums/EnvironmentVariable";
import { validateQuery } from "../services/QueryValidator";
import { BaseHttpController } from "./BaseHttpController";

const debug = Debug("pusher:requests");

function html(value: unknown): string {
    const text =
        typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";

    return text.replace(
        /[&<>"']/g,
        (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] ?? character)
    );
}

export class FrontController extends BaseHttpController {
    private indexFile: string;
    private redirectToAdminFile: string;
    private script: Promise<string> | undefined;

    constructor(protected app: Application) {
        super(app);

        let indexPath: string;
        if (fs.existsSync("dist/public/index.html")) {
            // In prod mode
            indexPath = "dist/public/index.html";
        } else if (fs.existsSync("index.html")) {
            // In dev mode
            indexPath = "index.html";
        } else {
            throw new Error("Could not find index.html file");
        }

        let redirectToAdminPath: string;
        if (fs.existsSync("dist/public/redirectToAdmin.html")) {
            // In prod mode
            redirectToAdminPath = "dist/public/redirectToAdmin.html";
        } else if (fs.existsSync("redirectToAdmin.html")) {
            // In dev mode
            redirectToAdminPath = "redirectToAdmin.html";
        } else {
            throw new Error("Could not find redirectToAdmin.html file");
        }

        this.indexFile = fs.readFileSync(indexPath, "utf8");
        this.redirectToAdminFile = fs.readFileSync(redirectToAdminPath, "utf8");

        // Pre-parse the index file for speed (and validation)
        Mustache.parse(this.indexFile);
    }

    private async getScript() {
        if (this.script) {
            return this.script;
        }
        this.script = adminService.getCapabilities().then((capabilities) => {
            return (
                "window.env = " +
                JSON.stringify(FRONT_ENVIRONMENT_VARIABLES) +
                "\nwindow.capabilities = " +
                JSON.stringify(capabilities)
            );
        });
        return this.script;
    }

    routes(): void {
        this.front();
    }

    private getFullUrl(req: Request): string {
        let protocol = req.header("X-Forwarded-Proto");
        if (!protocol) {
            protocol = req.protocol;
        }
        return `${protocol}://${req.get("host")}${req.originalUrl}`;
    }

    private async redirectToStartRoom(req: Request, res: Response): Promise<void> {
        debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
        res.set("Cache-Control", "no-store");

        if (ADMIN_API_URL) {
            try {
                const response = await axios.get<unknown>(`${ADMIN_API_URL}/api/map`, {
                    headers: {
                        Authorization: ADMIN_API_TOKEN ? `Bearer ${ADMIN_API_TOKEN}` : "",
                        "X-User-ID": req.header("X-User-ID") ?? "",
                        "X-User-Email": req.header("X-User-Email") ?? "",
                        "X-User-Username": req.header("X-User-Username") ?? req.header("X-User-Name") ?? "",
                        "X-User-Git-Username": req.header("X-User-Git-Username") ?? "",
                        "X-User-Cursus-ID": req.header("X-User-Cursus-ID") ?? "",
                        "X-User-Cursus-Session-ID": req.header("X-User-Cursus-Session-ID") ?? "",
                        "X-User-Cursus-Role": req.header("X-User-Cursus-Role") ?? "",
                        "X-User-Authenticated": req.header("X-User-ID") ? "true" : "false",
                    },
                    params: {
                        playUri: this.getFullUrl(req),
                        userId: req.header("X-User-ID") ?? undefined,
                        primary_cursus_session_id: req.header("X-User-Cursus-Session-ID") ?? undefined,
                    },
                    validateStatus: () => true,
                });
                const data = response.data as {
                    redirectUrl?: string;
                    mode?: string;
                    maps?: Array<{ id: string; name: string; description?: string; previewImageUrl?: string }>;
                    error?: string;
                };
                if (response.status >= 200 && response.status < 300 && data?.redirectUrl) {
                    res.status(303).redirect(data.redirectUrl);
                    return;
                }
                if (
                    response.status >= 200 &&
                    response.status < 300 &&
                    data?.mode === "selection" &&
                    data.maps?.length
                ) {
                    this.displayMapSelector(req, res, data.maps);
                    return;
                }
                if (
                    response.status === 409 ||
                    response.status === 503 ||
                    data?.error === "CAMPUS_MAP_UNAVAILABLE" ||
                    data?.error === "CURSUS_SESSION_REQUIRED"
                ) {
                    this.displayMapUnavailable(res);
                    return;
                }
            } catch (error) {
                console.warn("Dynamic start room resolution failed; falling back to START_ROOM_URL.", error);
            }
        }

        if (!START_ROOM_URL || START_ROOM_URL === "/") {
            return this.displayFront(req, res, this.getFullUrl(req));
        }

        res.status(303).redirect(START_ROOM_URL);
    }

    front(): void {
        this.app.get("/api/1122/campus/maps/me", async (req: Request, res: Response) => {
            if (!ADMIN_API_URL) return res.status(503).json({ error: "CAMPUS_MAP_RESOLVER_UNAVAILABLE" });
            try {
                const response = await axios.get(`${ADMIN_API_URL}/api/campus/maps/me`, {
                    headers: this.authenticatedMapHeaders(req),
                    params: {
                        userId: req.header("X-User-ID") ?? undefined,
                        primary_cursus_session_id: req.header("X-User-Cursus-Session-ID") ?? undefined,
                    },
                    validateStatus: () => true,
                });
                res.status(response.status).json(response.data);
                return;
            } catch {
                res.status(502).json({ error: "CAMPUS_MAP_RESOLVER_FAILED" });
                return;
            }
        });

        this.app.post("/api/1122/campus/map-selection", async (req: Request, res: Response) => {
            if (!ADMIN_API_URL) return res.status(503).json({ error: "CAMPUS_MAP_RESOLVER_UNAVAILABLE" });
            try {
                const response = await axios.post(
                    `${ADMIN_API_URL}/api/campus/map-selection`,
                    {
                        mapId: req.body?.mapId,
                        userId: req.header("X-User-ID") ?? undefined,
                        primary_cursus_session_id: req.header("X-User-Cursus-Session-ID") ?? undefined,
                    },
                    {
                        headers: this.authenticatedMapHeaders(req),
                        validateStatus: () => true,
                    }
                );
                const data = response.data as { redirectUrl?: string; error?: string };
                if (response.status >= 200 && response.status < 300 && data.redirectUrl) {
                    res.status(303).redirect(data.redirectUrl);
                    return;
                }
                if (data.error === "MAP_SELECTION_NO_LONGER_AVAILABLE") {
                    await this.redirectToStartRoom(req, res);
                    return;
                }
                res.status(response.status).json(data);
                return;
            } catch {
                res.status(502).json({ error: "CAMPUS_MAP_SELECTION_FAILED" });
                return;
            }
        });

        this.app.get("/", (req: Request, res: Response) => {
            return this.redirectToStartRoom(req, res);
        });

        this.app.get("/_/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/_/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // this.app.get("/*/{*splat}", (req: Request, res: Response) => {
        //     /**
        //      * get infos from map file details
        //      */
        //     return this.displayFront(req, res, this.getFullUrl(req));
        // });
        // this.app.post("/*/{*splat}", (req: Request, res: Response) => {
        //     /**
        //      * get infos from map file details
        //      */
        //     return this.displayFront(req, res, this.getFullUrl(req));
        // });

        this.app.get("/@/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from admin else map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/@/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from admin else map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get("/~/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });
        this.app.post("/~/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            /**
             * get infos from map file details
             */
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get("/index.html", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect("/");
            return;
        });

        this.app.get("/static/images/favicons/manifest.json", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            const query = validateQuery(
                req,
                res,
                z.object({
                    url: z.string(),
                })
            );
            if (query === undefined) {
                return;
            }
            return this.displayManifestJson(req, res, query.url);
        });

        this.app.get("/login", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // @deprecated
        this.app.get("/jwt", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        // @deprecated
        this.app.get("/register/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            return this.displayFront(req, res, this.getFullUrl(req));
        });

        this.app.get(
            "/.well-known/cf-custom-hostname-challenge/{*splat}",
            [notWaHost],
            async (req: Request, res: Response) => {
                debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
                try {
                    const response = await adminService.fetchWellKnownChallenge(req.hostname);
                    res.status(200).send(response);
                    return;
                } catch (e) {
                    Sentry.captureException(e);
                    console.error(e);
                    res.status(526).send("Fail on challenging hostname");
                    return;
                }
            }
        );

        this.app.get("/server.json", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.json({
                domain: process.env.PUSHER_URL,
                name: process.env.SERVER_NAME || "1122 Virtual Campus",
                motd: process.env.SERVER_MOTD || "Welcome to 1122 Virtual Campus",
                icon: process.env.SERVER_ICON || process.env.PUSHER_URL + "/static/images/1122/favicon.png",
                version: version + (process.env.NODE_ENV !== "production" ? "-dev" : ""),
            });
            return;
        });

        this.app.get("/src/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });

        this.app.get("/node_modules/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });

        this.app.get("/@fs/{*splat}", (req: Request, res: Response) => {
            debug(`FrontController => [${req.method}] ${req.originalUrl} — IP: ${req.ip} — Time: ${Date.now()}`);
            res.status(303).redirect(`${VITE_URL}${decodeURI(req.path)}`);
        });
    }

    private authenticatedMapHeaders(req: Request): Record<string, string> {
        return {
            Authorization: ADMIN_API_TOKEN ? `Bearer ${ADMIN_API_TOKEN}` : "",
            "X-User-ID": req.header("X-User-ID") ?? "",
            "X-User-Email": req.header("X-User-Email") ?? "",
            "X-User-Username": req.header("X-User-Username") ?? req.header("X-User-Name") ?? "",
            "X-User-Git-Username": req.header("X-User-Git-Username") ?? "",
            "X-User-Cursus-ID": req.header("X-User-Cursus-ID") ?? "",
            "X-User-Cursus-Session-ID": req.header("X-User-Cursus-Session-ID") ?? "",
            "X-User-Cursus-Role": req.header("X-User-Cursus-Role") ?? "",
            "X-User-Authenticated": req.header("X-User-ID") ? "true" : "false",
        };
    }

    private displayMapSelector(
        _req: Request,
        res: Response,
        maps: Array<{ id: string; name: string; description?: string; previewImageUrl?: string }>
    ): void {
        res.set("Cache-Control", "no-cache")
            .type("html")
            .send(
                `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Select campus map</title><style>body{margin:0;font-family:Inter,system-ui,sans-serif;background:#101418;color:#f7f7f2}.wrap{max-width:960px;margin:0 auto;padding:48px 20px}h1{font-size:28px;margin:0 0 24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}.map{background:#1b2229;border:1px solid #33404a;border-radius:8px;padding:18px;text-align:left;color:inherit;min-height:150px}.map strong{font-size:18px}.map p{color:#bac4cc}.map button{margin-top:16px;padding:10px 14px;border:0;border-radius:6px;background:#2f8fed;color:white;font-weight:700;cursor:pointer}.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;margin-bottom:12px}</style></head><body><main class="wrap"><h1>Select your campus map</h1><div class="grid">${maps
                    .map(
                        (map) =>
                            `<article class="map">${
                                map.previewImageUrl
                                    ? `<img class="thumb" src="${html(map.previewImageUrl)}" alt="">`
                                    : ""
                            }<strong>${html(map.name)}</strong>${
                                map.description ? `<p>${html(map.description)}</p>` : ""
                            }<form method="post" action="/api/1122/campus/map-selection"><input type="hidden" name="mapId" value="${html(
                                map.id
                            )}"><button>Enter</button></form></article>`
                    )
                    .join("")}</div></main></body></html>`
            );
    }

    private displayMapUnavailable(res: Response): void {
        res.status(503)
            .set("Cache-Control", "no-cache")
            .type("html")
            .send(
                `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Campus map unavailable</title><style>body{margin:0;font-family:Inter,system-ui,sans-serif;background:#101418;color:#f7f7f2}.wrap{max-width:640px;margin:0 auto;padding:64px 20px}p{color:#bac4cc}</style></head><body><main class="wrap"><h1>Campus map is currently unavailable</h1><p>Please try again later or contact a 1122 platform administrator.</p></main></body></html>`
            );
    }

    private async displayFront(req: Request, res: Response, url: string) {
        const builder = new MetaTagsBuilder(url);
        let html = this.indexFile;

        let redirectUrl: string | undefined;

        try {
            redirectUrl = await builder.getRedirectUrl();
        } catch (e) {
            console.info(`Cannot get redirect URL "%s"`, url, e);
        }

        if (redirectUrl) {
            const redirect = redirectUrl;
            res.redirect(redirect);
            return;
        }

        // Read the access_key from the query parameter. If it is set, redirect to the admin to attempt a login.
        const accessKey = req.query.access_key;
        if (accessKey && typeof accessKey === "string" && accessKey.length > 0) {
            if (!AUTOLOGIN_URL) {
                res.status(400).send("AUTOLOGIN_URL is not configured.");
                return;
            }
            const html = Mustache.render(this.redirectToAdminFile, {
                accessKey,
                AUTOLOGIN_URL,
            });
            res.set("Cache-Control", "no-cache").type("html").send(html);
            return;
        }

        // get auth token from post /authToken
        const { authToken } = req.body ?? {};

        try {
            const metaTagsData = await builder.getMeta(req.header("User-Agent"));
            const mapDetails = await builder.getMapDetails();
            let option = {};
            const secondaryPalette = getStringPalette(mapDetails?.primaryColor, "secondary");
            const contrastPalette = getStringPalette(mapDetails?.backgroundColor, "contrast");
            let cssVariablesOverride = "";
            if (secondaryPalette || contrastPalette) {
                cssVariablesOverride = wrapWithStyleTag(`${secondaryPalette}\n${contrastPalette}`);
            }
            if (req.query.logrocket === "true" && LOGROCKET_ID != undefined) {
                option = {
                    ...option,
                    /* TODO change it to push data from admin */
                    logRocketId: LOGROCKET_ID,
                    userId: uuid(),
                };
            }
            html = Mustache.render(this.indexFile, {
                ...metaTagsData,
                // TODO change it to push data from admin
                msApplicationTileImage: metaTagsData.favIcons[metaTagsData.favIcons.length - 1].src,
                url,
                script: await this.getScript(),
                authToken: authToken,
                googleDrivePickerClientId: GOOGLE_DRIVE_PICKER_CLIENT_ID,
                cssVariablesOverride,
                ...option,
            });
        } catch (e) {
            console.info(`Cannot render metatags on "%"`, url, e);
        }

        res.set("Cache-Control", "no-cache").type("html").send(html);
        return;
    }

    private async displayManifestJson(req: Request, res: Response, url: string) {
        const builder = new MetaTagsBuilder(url);

        const metaTagsData = await builder.getMeta(req.header("User-Agent"));

        const manifest = {
            short_name: metaTagsData.title,
            name: metaTagsData.title,
            icons: metaTagsData.manifestIcons,
            start_url: url.replace(`${req.protocol}://${req.hostname}`, ""),
            background_color: metaTagsData.themeColor,
            display_override: ["window-control-overlay", "minimal-ui"],
            display: "standalone",
            orientation: "portrait-primary",
            scope: "/",
            lang: "en",
            theme_color: metaTagsData.themeColor,
            shortcuts: [
                {
                    name: metaTagsData.title,
                    short_name: metaTagsData.title,
                    description: metaTagsData.description,
                    url: "/",
                    icons: [
                        {
                            src: "/static/images/favicons/android-icon-192x192.png",
                            sizes: "192x192",
                            type: "image/png",
                        },
                    ],
                },
            ],
            description: metaTagsData.description,
            screenshots: [],
            related_applications: [
                {
                    platform: "web",
                    url: "https://workadventu.re",
                },
                {
                    platform: "play",
                    url: "https://play.workadventu.re",
                },
            ],
        };

        res.contentType("application/manifest+json").json(manifest);
        return;
    }
}
