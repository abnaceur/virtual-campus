import { analyticsRepository } from "../db/Database";

export class Admin1122DashboardService {
    public getSummary(filter: { from?: Date; to?: Date; world?: string; roomId?: string }) {
        return analyticsRepository.getDashboardSummary(filter);
    }
}

export const admin1122DashboardService = new Admin1122DashboardService();
