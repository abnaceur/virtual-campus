import axios from "axios";
import {
    VC_GATEWAY_ATTENDANCE_BATCH_SIZE,
    VC_GATEWAY_ATTENDANCE_CLIENT_ID,
    VC_GATEWAY_ATTENDANCE_CLIENT_SECRET,
    VC_GATEWAY_ATTENDANCE_ENABLED,
    VC_GATEWAY_ATTENDANCE_SCOPE,
    VC_GATEWAY_ATTENDANCE_SYNC_INTERVAL_MS,
    VC_GATEWAY_BASE_URL,
    VC_GATEWAY_TOKEN_AUTH_METHOD,
    VC_GATEWAY_TOKEN_URL,
} from "../../enums/EnvironmentVariable";
import type { AnalyticsRepository } from "./AnalyticsRepository";
import type { GatewayAttendanceDailyRecord } from "./AnalyticsTypes";

type CachedToken = { value: string; expiresAt: number };

export class GatewayAttendanceSyncService {
    private interval: NodeJS.Timeout | undefined;
    private running = false;
    private token: CachedToken | undefined;
    private warnedAboutConfiguration = false;

    public constructor(private readonly repository: () => AnalyticsRepository) {}

    public start(): void {
        if (!VC_GATEWAY_ATTENDANCE_ENABLED || this.interval) return;
        this.run().catch((error) => console.warn("1122 attendance Gateway sync failed unexpectedly", error));
        this.interval = setInterval(() => {
            this.run().catch((error) => console.warn("1122 attendance Gateway sync failed unexpectedly", error));
        }, VC_GATEWAY_ATTENDANCE_SYNC_INTERVAL_MS);
        this.interval.unref();
    }

    public async run(): Promise<void> {
        if (this.running || !VC_GATEWAY_ATTENDANCE_ENABLED) return;
        if (
            !VC_GATEWAY_BASE_URL ||
            !VC_GATEWAY_TOKEN_URL ||
            !VC_GATEWAY_ATTENDANCE_CLIENT_ID ||
            !VC_GATEWAY_ATTENDANCE_CLIENT_SECRET
        ) {
            if (!this.warnedAboutConfiguration) {
                console.warn(
                    "1122 attendance Gateway sync is enabled but its base URL, token URL, client ID, or client secret is missing"
                );
                this.warnedAboutConfiguration = true;
            }
            return;
        }

        this.running = true;
        const repository = this.repository();
        let items: Awaited<ReturnType<AnalyticsRepository["claimGatewayAttendance"]>> = [];
        try {
            items = await repository.claimGatewayAttendance(VC_GATEWAY_ATTENDANCE_BATCH_SIZE, new Date());
            if (!items.length) return;
            const token = await this.getAccessToken();
            await axios.post(
                `${VC_GATEWAY_BASE_URL.replace(/\/$/, "")}/integrations/virtual-campus/attendance/batch`,
                { records: items.map((item) => this.toPayload(item.record)) },
                {
                    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
                    timeout: 10_000,
                }
            );
            await repository.markGatewayAttendanceDelivered(items, new Date());
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 401) this.token = undefined;
            if (items.length) {
                const attempts = Math.max(...items.map((item) => item.attempts));
                const delayMs = Math.min(300_000, 5_000 * 2 ** Math.min(attempts - 1, 6));
                await repository.markGatewayAttendanceFailed(
                    items,
                    this.errorMessage(error),
                    new Date(Date.now() + delayMs)
                );
            }
            console.warn("1122 attendance Gateway delivery failed", this.errorMessage(error));
        } finally {
            this.running = false;
        }
    }

    private async getAccessToken(): Promise<string> {
        if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
        const form = new URLSearchParams({
            grant_type: "client_credentials",
            scope: VC_GATEWAY_ATTENDANCE_SCOPE,
        });
        const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
        if (VC_GATEWAY_TOKEN_AUTH_METHOD === "client_secret_basic") {
            headers.Authorization = `Basic ${Buffer.from(
                `${VC_GATEWAY_ATTENDANCE_CLIENT_ID}:${VC_GATEWAY_ATTENDANCE_CLIENT_SECRET}`
            ).toString("base64")}`;
        } else {
            form.set("client_id", VC_GATEWAY_ATTENDANCE_CLIENT_ID as string);
            form.set("client_secret", VC_GATEWAY_ATTENDANCE_CLIENT_SECRET as string);
        }
        const response = await axios.post(VC_GATEWAY_TOKEN_URL as string, form.toString(), {
            headers,
            timeout: 10_000,
        });
        const accessToken = response.data?.access_token;
        if (typeof accessToken !== "string" || !accessToken)
            throw new Error("Gateway token response has no access_token");
        const expiresIn = Math.max(60, Number(response.data?.expires_in) || 300);
        this.token = { value: accessToken, expiresAt: Date.now() + expiresIn * 1000 };
        return accessToken;
    }

    private toPayload(record: GatewayAttendanceDailyRecord): Record<string, unknown> {
        return {
            username: record.username,
            oauth_user_id: record.oauthUserId,
            cursus_id: record.cursusId,
            cursus_session_id: record.cursusSessionId,
            campus_map_ids: record.campusMapIds,
            attendance_date: record.attendanceDate,
            timezone: record.timezone,
            unique_connected_seconds: record.uniqueConnectedSeconds,
            session_count: record.sessionCount,
            first_connected_at: record.firstConnectedAt?.toISOString() ?? null,
            last_disconnected_at: record.lastDisconnectedAt?.toISOString() ?? null,
            calculation_version: record.calculationVersion,
            source_updated_at: record.sourceUpdatedAt.toISOString(),
        };
    }

    private errorMessage(error: unknown): string {
        if (axios.isAxiosError(error)) {
            return `${error.message}${error.response?.status ? ` (HTTP ${error.response.status})` : ""}`;
        }
        return error instanceof Error ? error.message : String(error);
    }
}
