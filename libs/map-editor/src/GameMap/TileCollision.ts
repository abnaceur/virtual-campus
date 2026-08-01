import { GameMapProperties } from "../types";

export type TileCollisionProperties = Record<string, unknown>;

/**
 * Returns whether a tile should block the current player.
 *
 * `collides: true` always blocks. A non-empty `requiredTag` blocks only when
 * the player does not have that tag. Hidden layers never block.
 */
export function isTileColliding(
    properties: TileCollisionProperties,
    userTags: ReadonlySet<string>,
    layerVisible = true
): boolean {
    if (!layerVisible) {
        return false;
    }

    if (properties[GameMapProperties.COLLIDES] === true) {
        return true;
    }

    const requiredTag = properties[GameMapProperties.REQUIRED_TAG];
    return typeof requiredTag === "string" && requiredTag.length > 0 && !userTags.has(requiredTag);
}
