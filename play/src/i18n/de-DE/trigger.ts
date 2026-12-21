import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const trigger: DeepPartial<Translation["trigger"]> = {
    cowebsite: `[LEERTASTE] um die Webseite zu öffnen 👀`,
    jitsiRoom: "[LEERTASTE] um 1122 meet zu betreten 👀",
    newTab: "[LEERTASTE] um neuen Tab zu öffnen 👀",
    object: "[LEERTASTE] um zu interagieren 👀",
    spaceKeyboard: "[LEERTASTE]",
    escapeKeyboard: "[ESC]",
    mobile: {
        cowebsite: "👆 um die Webseite zu öffnen 👀",
        jitsiRoom: "👆 um 1122 meet zu betreten 👀",
        newTab: "👆 um neuen Tab zu öffnen 👀",
        object: "👆 um zu interagieren 👀",
    },
};

export default trigger;
