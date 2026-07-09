import type { AvailabilityStatus, SayMessage } from "@workadventure/messages";
import type { VisualTagPayload } from "../../../1122/StaffBadge";
import type { CompanionTextureDescriptionInterface } from "../Companion/CompanionTextures";
import type { WokaTextureDescriptionInterface } from "../Entity/PlayerTextures";

export interface PlayerInterface {
    //jid: any;
    userId: number;
    name: string;
    characterTextures: WokaTextureDescriptionInterface[];
    visitCardUrl: string | null;
    companionTexture?: CompanionTextureDescriptionInterface;
    userUuid: string;
    availabilityStatus: AvailabilityStatus;
    color?: string | null;
    outlineColor?: number;
    tags?: string[];
    visualTag?: VisualTagPayload;
    isLogged?: boolean;
    chatID?: string;
    sayMessage?: SayMessage;
    //chat interface
    //companion: string | null;
    //wokaSrc?: string;
}
