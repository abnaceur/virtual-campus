/// <reference path="../node_modules/@workadventure/iframe-api-typings/iframe_api.d.ts" />

let currentPopup = undefined;

async function waitForWorkAdventureApi(timeoutMs = 5000) {
    const startedAt = Date.now();

    while (typeof globalThis.WA === "undefined") {
        if (Date.now() - startedAt > timeoutMs) {
            throw new Error("WorkAdventure iframe API was not injected before the starter script timeout");
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    if (typeof globalThis.WA.onInit === "function") {
        await globalThis.WA.onInit();
    }

    return globalThis.WA;
}

function closePopup() {
    if (currentPopup !== undefined) {
        currentPopup.close();
        currentPopup = undefined;
    }
}

waitForWorkAdventureApi()
    .then((WA) => {
        const today = new Date();
        const time = `${today.getHours()}:${String(today.getMinutes()).padStart(2, "0")}`;

        WA.room.onEnterZone("clock", () => {
            WA.chat.sendChatMessage("Message from the Scripting API", "MrRobot");
            currentPopup = WA.ui.openPopup("clockPopup", `It's ${time}`, []);
        });

        WA.room.onLeaveZone("clock", closePopup);
    })
    .catch((error) => {
        console.error("Starter map script failed to initialize", error);
    });
