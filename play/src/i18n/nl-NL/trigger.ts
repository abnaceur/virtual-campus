import type { Translation } from "../i18n-types";
import type { DeepPartial } from "../DeepPartial";

const trigger: DeepPartial<Translation["trigger"]> = {
    cowebsite: `[SPATIE] om de website te openen 👀`,
    jitsiRoom: "[SPATIE] om 1122 meet binnen te gaan 👀",
    newTab: "[SPATIE] om een nieuw tabblad te openen 👀",
    object: "[SPATIE] om ermee te interageren 👀",
    spaceKeyboard: "[SPATIE]",
    escapeKeyboard: "[ESC]",
    mobile: {
        cowebsite: "👆 om de website te openen 👀",
        jitsiRoom: "👆 om 1122 meet binnen te gaan 👀",
        newTab: "👆 om een nieuw tabblad te openen 👀",
        object: "👆 om ermee te interageren 👀",
    },
};

export default trigger;
