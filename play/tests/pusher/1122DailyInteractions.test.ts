import { describe, expect, it } from "vitest";
import { InMemoryAnalyticsRepository } from "../../src/pusher/1122/db/repositories/InMemoryAnalyticsRepository";
import {
    CAMPUS_INTERACTION_TYPES,
    interactionTypeForSourceEvent,
    normalizeInteractionUsername,
} from "../../src/pusher/1122/analytics/InteractionTypes";

describe("daily Gateway username interaction reports", () => {
    it("normalizes usernames and accepts only deterministic registered sources", () => {
        expect(normalizeInteractionUsername("  AbN.User ")).toBe("abn.user");
        expect(interactionTypeForSourceEvent("publicEvent")).toBe(CAMPUS_INTERACTION_TYPES.ACTION_TRIGGERED);
        expect(interactionTypeForSourceEvent("user_moved_sampled")).toBeUndefined();
        expect(interactionTypeForSourceEvent("updateChatIdMessage")).toBeUndefined();
    });

    it("groups actions by local day and exact case-insensitive username", async () => {
        const repository = new InMemoryAnalyticsRepository();
        await repository.addInteractionEvents([
            {
                eventId: "00000000-0000-4000-8000-000000000001",
                eventType: "map.action.triggered",
                eventCategory: "map",
                actorUserUuid: "user-1",
                actorUsername: "GatewayUser",
                targetUserUuid: "peer-1",
                occurredAt: new Date("2026-07-15T19:59:00.000Z"),
            },
            {
                eventId: "00000000-0000-4000-8000-000000000002",
                eventType: "group.joined",
                eventCategory: "group",
                actorUserUuid: "user-1",
                actorUsername: "gatewayuser",
                targetUserUuid: "peer-1",
                occurredAt: new Date("2026-07-15T20:01:00.000Z"),
            },
            {
                eventId: "00000000-0000-4000-8000-000000000003",
                eventType: "map.action.triggered",
                eventCategory: "map",
                actorUserUuid: "peer-1",
                actorUsername: "OtherUser",
                targetUserUuid: "user-1",
                occurredAt: new Date("2026-07-15T20:02:00.000Z"),
            },
        ]);

        const result = await repository.listUserDailyInteractionReports({
            actorUsername: " GATEWAYUSER ",
            timezone: "Asia/Dubai",
            limit: 25,
            offset: 0,
        });

        expect(result.total).toBe(2);
        expect(result.items.map((row) => row.date)).toEqual(["2026-07-16", "2026-07-15"]);
        expect(result.items.reduce((sum, row) => sum + row.totalInteractions, 0)).toBe(2);
        expect(result.items[0]?.uniquePeerCount).toBe(1);
        expect(result.items[0]?.types).toEqual([
            {
                eventType: "group.joined",
                eventCategory: "group",
                count: 1,
                uniqueTargetCount: 1,
            },
        ]);
    });

    it("counts only actor actions and paginates grouped user-day rows", async () => {
        const repository = new InMemoryAnalyticsRepository();
        await repository.addInteractionEvents([
            {
                eventId: "00000000-0000-4000-8000-000000000011",
                eventType: "map.action.triggered",
                eventCategory: "map",
                actorUserUuid: "actor",
                actorUsername: "actor",
                targetUserUuid: "target",
                occurredAt: new Date("2026-07-16T10:00:00.000Z"),
            },
            {
                eventId: "00000000-0000-4000-8000-000000000012",
                eventType: "map.action.triggered",
                eventCategory: "map",
                actorUserUuid: "actor",
                actorUsername: "actor",
                targetUserUuid: "target",
                occurredAt: new Date("2026-07-17T10:00:00.000Z"),
            },
        ]);
        const target = await repository.listUserDailyInteractionReports({
            actorUsername: "target",
            timezone: "UTC",
            limit: 25,
            offset: 0,
        });
        expect(target.total).toBe(0);
        const page = await repository.listUserDailyInteractionReports({
            actorUsername: "actor",
            timezone: "UTC",
            limit: 1,
            offset: 0,
        });
        expect(page.total).toBe(2);
        expect(page.items).toHaveLength(1);
    });
});
