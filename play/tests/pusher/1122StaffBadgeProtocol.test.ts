import { describe, expect, it } from "vitest";
import { AvailabilityStatus, PositionMessage_Direction, UserJoinedMessage } from "@workadventure/messages";

describe("1122 staff badge protocol", () => {
    it("preserves user tags on UserJoinedMessage for front staff badge rendering", () => {
        const encoded = UserJoinedMessage.encode({
            userId: 12,
            name: "Staff User",
            characterTextures: [],
            position: {
                x: 100,
                y: 120,
                direction: PositionMessage_Direction.DOWN,
                moving: false,
            },
            companionTexture: undefined,
            visitCardUrl: "",
            userUuid: "staff-user",
            outlineColor: 0,
            hasOutline: false,
            availabilityStatus: AvailabilityStatus.ONLINE,
            variables: {},
            chatID: undefined,
            sayMessage: undefined,
            tag: ["student", "staff"],
        }).finish();

        expect(UserJoinedMessage.decode(encoded).tag).toEqual(["student", "staff"]);
    });
});
