import { describe, expect, it } from "vitest";
import { GameMapProperties } from "../../src/types";
import { isTileColliding } from "../../src/GameMap/TileCollision";

describe("isTileColliding", () => {
    it("always blocks collides tiles", () => {
        expect(
            isTileColliding(
                {
                    [GameMapProperties.COLLIDES]: true,
                    [GameMapProperties.REQUIRED_TAG]: "staff",
                },
                new Set(["staff"])
            )
        ).toBe(true);
    });

    it("allows a player with the required tag through", () => {
        expect(isTileColliding({ [GameMapProperties.REQUIRED_TAG]: "staff" }, new Set(["staff", "student"]))).toBe(
            false
        );
    });

    it("blocks a player missing the required tag", () => {
        expect(isTileColliding({ [GameMapProperties.REQUIRED_TAG]: "staff" }, new Set(["student"]))).toBe(true);
    });

    it("does not block ordinary walkable tiles", () => {
        expect(isTileColliding({}, new Set())).toBe(false);
    });

    it("does not collide while the layer is hidden", () => {
        expect(isTileColliding({ [GameMapProperties.COLLIDES]: true }, new Set(), false)).toBe(false);
        expect(isTileColliding({ [GameMapProperties.REQUIRED_TAG]: "staff" }, new Set(), false)).toBe(false);
    });
});
