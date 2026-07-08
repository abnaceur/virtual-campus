import { VC_ANALYTICS_DB_URL, VC_ANALYTICS_ENABLED } from "../../enums/EnvironmentVariable";
import type { AnalyticsRepository } from "../analytics/AnalyticsRepository";
import { InMemoryAnalyticsRepository } from "./repositories/InMemoryAnalyticsRepository";
import { PostgresAnalyticsRepository } from "./repositories/PostgresAnalyticsRepository";

class CampusAnalyticsDatabase {
    private repository: AnalyticsRepository = new InMemoryAnalyticsRepository();

    public constructor() {
        if (!VC_ANALYTICS_DB_URL) {
            return;
        }

        const postgresRepository = new PostgresAnalyticsRepository(VC_ANALYTICS_DB_URL);
        this.repository = postgresRepository;
        postgresRepository.initialise().catch((error) => {
            console.warn(
                "1122 analytics: PostgreSQL initialization failed; falling back to in-memory analytics",
                error
            );
            this.repository = new InMemoryAnalyticsRepository();
        });
    }

    public getRepository(): AnalyticsRepository {
        return this.repository;
    }

    public isEnabled(): boolean {
        return VC_ANALYTICS_ENABLED;
    }
}

export const campusAnalyticsDatabase = new CampusAnalyticsDatabase();
export const analyticsRepository = campusAnalyticsDatabase.getRepository();
