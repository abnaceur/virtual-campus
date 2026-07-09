export const STAFF_BADGE_PLAYER_VARIABLE = "__1122_staff_badge";
export const VISUAL_TAG_PLAYER_VARIABLE = "__1122_visual_tag";

export type VisualTagPayload = {
    slug: string;
    label: string;
    color: string;
    textColor: string;
};

export const DEFAULT_STAFF_VISUAL_TAG: VisualTagPayload = {
    slug: "staff",
    label: "STAFF",
    color: "#1B6EF3",
    textColor: "#FFFFFF",
};

function isVisualTagPayload(value: unknown): value is VisualTagPayload {
    if (typeof value !== "object" || value === null) {
        return false;
    }

    const candidate = value as Partial<VisualTagPayload>;
    return (
        typeof candidate.slug === "string" &&
        typeof candidate.label === "string" &&
        typeof candidate.color === "string" &&
        typeof candidate.textColor === "string"
    );
}

export function normalizeVisualTagPayload(value: unknown): VisualTagPayload | undefined {
    if (value === undefined || value === null || value === false) {
        return undefined;
    }

    if (typeof value === "string") {
        if (value === "" || value === "false" || value === "null") {
            return undefined;
        }
        try {
            return normalizeVisualTagPayload(JSON.parse(value));
        } catch (_error) {
            return undefined;
        }
    }

    if (isVisualTagPayload(value)) {
        return {
            slug: value.slug,
            label: value.label.toUpperCase(),
            color: value.color,
            textColor: value.textColor,
        };
    }

    return undefined;
}

export function toStaffBadgeOptions(visualTag: VisualTagPayload = DEFAULT_STAFF_VISUAL_TAG): {
    label: string;
    background: string;
    textColor: string;
} {
    return {
        label: visualTag.label.toUpperCase(),
        background: visualTag.color,
        textColor: visualTag.textColor,
    };
}
