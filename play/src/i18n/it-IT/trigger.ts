import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const trigger: DeepPartial<Translation["trigger"]> = {
    cowebsite: `[SPAZIO] per aprire il sito web 👀`,
    jitsiRoom: "[SPAZIO] per entrare in 1122 meet 👀",
    newTab: "[SPAZIO] per aprire una nuova scheda 👀",
    object: "[SPAZIO] per interagire con esso 👀",
    spaceKeyboard: "[SPAZIO]",
    escapeKeyboard: "[ESC]",
    mobile: {
        cowebsite: "👆 per aprire il sito web 👀",
        jitsiRoom: "👆 per entrare in 1122 meet 👀",
        newTab: "👆 per aprire una nuova scheda 👀",
        object: "👆 per interagire con esso 👀",
    },
};

export default trigger;
