import { VC_ANALYTICS_DB_URL, VC_ANALYTICS_ENABLED } from "../../enums/EnvironmentVariable";
import type { AnalyticsRepository } from "../analytics/AnalyticsRepository";
import { InMemoryAnalyticsRepository } from "./repositories/InMemoryAnalyticsRepository";
import { PostgresAnalyticsRepository } from "./repositories/PostgresAnalyticsRepository";

class CampusAnalyticsDatabase {
    private repository: AnalyticsRepository = new InMemoryAnalyticsRepository();
    private staleSessionInterval: NodeJS.Timeout | undefined;

    public constructor() {
        if (!VC_ANALYTICS_DB_URL) {
            this.startStaleSessionReconciler();
            return;
        }

        const postgresRepository = new PostgresAnalyticsRepository(VC_ANALYTICS_DB_URL);
        this.repository = postgresRepository;
        postgresRepository
            .initialise()
            .catch((error) => {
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
