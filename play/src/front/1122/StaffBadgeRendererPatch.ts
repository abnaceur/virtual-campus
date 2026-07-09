import { Character } from "../Phaser/Entity/Character";
import { DEFAULT_STAFF_VISUAL_TAG } from "../../1122/StaffBadge";

const PLAYER_NAME_Y = -25;
const STAFF_BADGE_GAP = 6;
const STAFF_BADGE_TOP_OFFSET = 11;
const MEGAPHONE_GAP = 8;

type StaffBadgeOptions = {
    label?: string;
    background?: string;
    textColor?: string;
};

type StaffBadgeSetter = (this: Character, visible: boolean, options?: StaffBadgeOptions) => void;

type CharacterPrototypeWithStaffBadgePatch = {
    setStaffBadge: StaffBadgeSetter;
    updateNameplateLayout: (this: Character) => void;
    __1122StaffBadgePatchInstalled?: boolean;
};

type CharacterNameplateInternals = {
    playerNameText?: Phaser.GameObjects.Text;
    staffBadgeText?: Phaser.GameObjects.Text;
    staffBadgeVisible?: boolean;
    statusDot?: {
        x: number;
        visible: boolean;
    };
    megaphoneIcon?: {
        setX: (x: number) => void;
        visible: boolean;
    };
};

function install1122StaffBadgeRendererPatch(): void {
    const prototype = Character.prototype as unknown as CharacterPrototypeWithStaffBadgePatch;

    if (prototype.__1122StaffBadgePatchInstalled) {
        return;
    }

    const originalSetStaffBadge = prototype.setStaffBadge;

    prototype.setStaffBadge = function setStaffBadgeWith1122Defaults(
        visible: boolean,
        options: StaffBadgeOptions = {}
    ): void {
        originalSetStaffBadge.call(this, visible, {
            label: options.label ?? DEFAULT_STAFF_VISUAL_TAG.label,
            background: options.background ?? DEFAULT_STAFF_VISUAL_TAG.color,
            textColor: options.textColor ?? DEFAULT_STAFF_VISUAL_TAG.textColor,
        });
    };

    prototype.updateNameplateLayout = function update1122NameplateLayout(): void {
        const character = this as unknown as CharacterNameplateInternals;
        const playerNameText = character.playerNameText;

        if (!playerNameText) {
            return;
        }

        if (character.statusDot) {
            character.statusDot.x = (playerNameText.getLeftCenter().x ?? 0) - 6;
            character.statusDot.visible = true;
        }

        const nameRightEdge = playerNameText.getRightCenter().x ?? 0;
        const badgeRightEdge = renderStaffBadgeOnTopRight(character, nameRightEdge);

        if (character.megaphoneIcon) {
            character.megaphoneIcon.setX(Math.max(nameRightEdge, badgeRightEdge) + MEGAPHONE_GAP);
            character.megaphoneIcon.visible = true;
        }
    };

    prototype.__1122StaffBadgePatchInstalled = true;
}

function renderStaffBadgeOnTopRight(character: CharacterNameplateInternals, nameRightEdge: number): number {
    const staffBadgeText = character.staffBadgeText;

    if (!staffBadgeText || !character.staffBadgeVisible) {
        return nameRightEdge;
    }

    staffBadgeText.setOrigin(0, 0.5);
    staffBadgeText.setPosition(nameRightEdge + STAFF_BADGE_GAP, PLAYER_NAME_Y - STAFF_BADGE_TOP_OFFSET);

    return staffBadgeText.getRightCenter().x ?? nameRightEdge;
}

install1122StaffBadgeRendererPatch();
