import crypto from "crypto";

const SAFE_METADATA_KEYS = new Set([
    "messageCase",
    "queryType",
    "availabilityStatus",
    "cameraState",
    "microphoneState",
    "chatIdChanged",
    "reportedUserUuid",
    "banUserUuid",
    "roomID",
    "spaceName",
    "filterType",
    "name",
]);

export class AnalyticsSanitizer {
    public constructor(private readonly hashSecret: string) {}

    public hash(value: string | undefined): string {
        if (!value) {
            return "";
        }
        return crypto.createHmac("sha256", this.hashSecret).update(value).digest("hex");
    }

    public sanitizeMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
        if (!metadata) {
            return {};
        }

        const sanitized: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(metadata)) {
            if (!SAFE_METADATA_KEYS.has(key)) {
                continue;
            }
            if (value === undefined || value === null) {
                continue;
            }
            if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
                sanitized[key] = value;
            }
        }
        return sanitized;
    }
}
