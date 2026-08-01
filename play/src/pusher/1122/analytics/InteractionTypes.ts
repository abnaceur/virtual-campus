export const CAMPUS_INTERACTION_TYPES = {
    ACTION_TRIGGERED: "map.action.triggered",
} as const;

export type CampusInteractionType = (typeof CAMPUS_INTERACTION_TYPES)[keyof typeof CAMPUS_INTERACTION_TYPES];
export type CampusInteractionCategory = "peer" | "group" | "chat" | "meeting" | "map";

export const CAMPUS_INTERACTION_CATEGORY: Record<CampusInteractionType, CampusInteractionCategory> = {
    [CAMPUS_INTERACTION_TYPES.ACTION_TRIGGERED]: "map",
};

const MAP_ACTION_SOURCE_EVENTS = new Set([
    "publicEvent",
    "privateEvent",
    "backEvent",
    "itemEventMessage",
    "variableMessage",
    "setAreaPropertyVariableMessage",
]);

export function interactionTypeForSourceEvent(sourceEvent: string): CampusInteractionType | undefined {
    return MAP_ACTION_SOURCE_EVENTS.has(sourceEvent) ? CAMPUS_INTERACTION_TYPES.ACTION_TRIGGERED : undefined;
}

export function isCampusInteractionType(value: string): value is CampusInteractionType {
    return Object.values(CAMPUS_INTERACTION_TYPES).includes(value as CampusInteractionType);
}

export function normalizeInteractionUsername(username: string): string {
    return username.trim().toLowerCase();
}
