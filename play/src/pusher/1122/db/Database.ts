import { VC_ANALYTICS_DB_URL, VC_ANALYTICS_ENABLED } from "../../enums/EnvironmentVariable";
import type { AnalyticsRepository } from "../analytics/AnalyticsRepository";
import { GatewayAttendanceSyncService } from "../analytics/GatewayAttendanceSyncService";
import { InMemoryAnalyticsRepository } from "./repositories/InMemoryAnalyticsRepository";
import { PostgresAnalyticsRepository } from "./repositories/PostgresAnalyticsRepository";

class CampusAnalyticsDatabase {
    private repository: AnalyticsRepository = new InMemoryAnalyticsRepository();
    private staleSessionInterval: NodeJS.Timeout | undefined;
    private readonly gatewayAttendanceSync = new GatewayAttendanceSyncService(() => this.repository);

    public constructor() {
        if (process.env.VC_ANALYTICS_REQUIRED === "true" && (!VC_ANALYTICS_ENABLED || !VC_ANALYTICS_DB_URL)) {
            throw new Error("Persistent analytics is required: enable analytics and configure PostgreSQL.");
        }
        if (!VC_ANALYTICS_DB_URL) {
            this.startStaleSessionReconciler();
            this.gatewayAttendanceSync.start();
            return;
        }

        const postgresRepository = new PostgresAnalyticsRepository(VC_ANALYTICS_DB_URL);
        this.repository = postgresRepository;
        postgresRepository
            .initialise()
            .catch((error) => {
                if (process.env.VC_ANALYTICS_REQUIRED === "true") {
                    console.error("1122 analytics: PostgreSQL migration failed; stopping because persistence is required");
                    process.exit(1);
                }
                console.warn(
                    "1122 analytics: PostgreSQL initialization failed; falling back to in-memory analytics",
                    error
                );
                this.repository = new InMemoryAnalyticsRepository();
            })
            .finally(() => {
                this.repository.finalizeStaleSessions(new Date()).catch((error) => {
                    console.warn("1122 analytics: startup stale-session reconciliation failed", error);
                });
                this.startStaleSessionReconciler();
                this.gatewayAttendanceSync.start();
            });
    }

    public getRepository(): AnalyticsRepository {
        return this.repository;
    }

    public isEnabled(): boolean {
        return VC_ANALYTICS_ENABLED;
    }

    private startStaleSessionReconciler(): void {
        if (this.staleSessionInterval) {
            return;
        }
        this.staleSessionInterval = setInterval(() => {
            this.repository.finalizeStaleSessions(new Date()).catch((error) => {
                console.warn("1122 analytics: stale-session reconciliation failed", error);
            });
        }, 60_000);
        this.staleSessionInterval.unref();
    }
}

export const campusAnalyticsDatabase = new CampusAnalyticsDatabase();
export const analyticsRepository = campusAnalyticsDatabase.getRepository();
