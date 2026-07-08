import type { CampusDailyAttendance } from "../analytics/AnalyticsTypes";

export class Admin1122ExportService {
    public attendanceDailyToCsv(rows: CampusDailyAttendance[]): string {
        const header = [
            "date",
            "display_name",
            "email",
            "user_uuid",
            "world",
            "room_id",
            "sessions_count",
            "first_join_at",
            "last_leave_at",
            "total_duration_seconds",
            "active_minutes",
        ];
        const body = rows.map((row) =>
            [
                row.date,
                row.displayName,
                row.email ?? "",
                row.userUuid,
                row.world,
                row.roomId,
                row.sessionsCount,
                row.firstJoinAt.toISOString(),
                row.lastLeaveAt?.toISOString() ?? "",
                row.totalDurationSeconds,
                row.activeMinutes,
            ]
                .map((value) => `"${String(value).replace(/"/g, '""')}"`)
                .join(",")
        );
        return [header.join(","), ...body].join("\n");
    }
}

export const admin1122ExportService = new Admin1122ExportService();
