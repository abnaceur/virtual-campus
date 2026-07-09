<script lang="ts">
    import { onMount } from "svelte";
    import type { Game } from "../../Phaser/Game/Game";
    import type { LoginScene } from "../../Phaser/Login/LoginScene";
    import { LoginSceneName } from "../../Phaser/Login/LoginScene";
    import { MAX_USERNAME_LENGTH, ENABLE_OPENID } from "../../Enum/EnvironmentVariable";
    import logoImg from "../images/1122-logo.png";
    import bgMap from "../images/map-exemple.png";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { LL, locale } from "../../../i18n/i18n-svelte";
    import { NameNotValidError, NameTooLongError } from "../../Exception/NameError";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import {
        getOAuthUsernameForLogin,
        isOAuthUsernameLocked,
        resolveLoginSceneSubmittedName,
    } from "../../Connection/OAuthUsernameLock";

    export let game: Game;

    const loginScene = game.scene.getScene(LoginSceneName) as LoginScene;

    let oauthUsername = getOAuthUsernameForLogin(ENABLE_OPENID, () => localUserStore.getOAuthUsername());
    let isOauthUsernameLocked = isOAuthUsernameLocked(oauthUsername);
    $: isOauthUsernameLocked = isOAuthUsernameLocked(oauthUsername);
    let name = oauthUsername || gameManager.getPlayerName() || "";
    let startValidating = false;
    let errorName = "";

    let logo = gameManager.currentStartedRoom.loginSceneLogo ?? logoImg;
    let legals = gameManager.currentStartedRoom?.legals ?? {};

    const sceneBg = gameManager.currentStartedRoom.backgroundSceneImage ?? bgMap;

    let legalStrings: string[] = [];
    if (legals?.termsOfUseUrl) {
        legalStrings.push(
            '<a href="' +
                encodeURI(legals.termsOfUseUrl) +
                '" target="_blank" class="text-white no-underline hover:underline bold hover:text-white">' +
                $LL.login.termsOfUse() +
                "</a>"
        );
    }
    if (legals?.privacyPolicyUrl) {
        legalStrings.push(
            '<a href="' +
                encodeURI(legals.privacyPolicyUrl) +
                '" target="_blank" class="text-white no-underline hover:underline bold hover:text-white">' +
                $LL.login.privacyPolicy() +
                "</a>"
        );
    }
    if (legals?.cookiePolicyUrl) {
        legalStrings.push(
            '<a href="' +
                encodeURI(legals.cookiePolicyUrl) +
                '" target="_blank" class="text-white no-underline hover:underline bold hover:text-white">' +
                $LL.login.cookiePolicy() +
                "</a>"
        );
    }

    let legalString: string | undefined;
    if (legalStrings.length > 0) {
        if (Intl.ListFormat) {
            const formatter = new Intl.ListFormat($locale, { style: "long", type: "conjunction" });
            legalString = formatter.format(legalStrings);
        } else {
            // For old browsers
            legalString = legalStrings.join(", ");
        }
    }

    function sanitizeCampusUsername(value: unknown): string {
        if (typeof value !== "string") {
            return "";
        }
        const cleaned = value.trim();
        if (!cleaned) {
            return "";
        }
        return cleaned.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, MAX_USERNAME_LENGTH);
    }

    function resolveCampusOAuthUsername(profile: unknown): string {
        if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
            return "";
        }
        const raw = profile as Record<string, unknown>;
        return (
            sanitizeCampusUsername(raw.username) ||
            sanitizeCampusUsername(raw.git_username) ||
            sanitizeCampusUsername(raw.preferred_username) ||
            sanitizeCampusUsername(raw.full_name) ||
            sanitizeCampusUsername(raw.fullName) ||
            sanitizeCampusUsername(raw.name)
        );
    }

    async function hydrateOAuthGuardUsername(): Promise<void> {
        if (oauthUsername) {
            return;
        }

        try {
            const response = await fetch("/api/current-user", {
                credentials: "include",
                headers: { accept: "application/json" },
            });

            if (!response.ok) {
                return;
            }

            const resolvedUsername = resolveCampusOAuthUsername(await response.json());
            if (!resolvedUsername) {
                return;
            }

            oauthUsername = resolvedUsername;
            name = resolvedUsername;
            errorName = "";
            localUserStore.setOAuthUsername(resolvedUsername);
            gameManager.setPlayerName(resolvedUsername);
        } catch (error) {
            console.info("1122 OAuth guard profile is not available for the login scene", error);
        }
    }

    onMount(() => {
        void hydrateOAuthGuardUsername();
    });

    async function submit() {
        startValidating = true;

        const finalName = resolveLoginSceneSubmittedName(name, oauthUsername);
        if (finalName !== "") {
            try {
                await loginScene.login(finalName);
            } catch (err) {
                if (err instanceof NameTooLongError) {
                    errorName = $LL.login.input.name.tooLongError();
                } else if (err instanceof NameNotValidError) {
                    errorName = $LL.login.input.name.notValidError();
                } else {
                    errorName = $LL.login.genericError();
                    throw err;
                }
            }
        }
    }

    function getBackgroundColor() {
        if (!gameManager.currentStartedRoom) return undefined;
        return gameManager.currentStartedRoom.backgroundColor;
    }

    /* eslint-disable svelte/no-at-html-tags */
</script>

<section class="self-center absolute z-30 top-0 text-center w-full block">
    <img
        draggable="false"
        src={logo}
        alt="logo"
        class="main-logo mt-8 {gameManager.currentStartedRoom.loginSceneLogo ? 'max-h-[200px] object-cover' : ''}"
        style="width: 333px;"
    />
</section>

<form
    class="loginScene h-dvh flex flex-col items-center justify-center pointer-events-auto relative z-30"
    on:submit|preventDefault={submit}
>
    <div class="w-full sm:w-96 md:w-10/12 lg:w-1/2 xl:w-1/3 rounded mx-auto text-center p-8">
        <section class="text-center flex h-fit flex-col justify-center items-center mb-0">
            <span class="text-white text-lg bold">
                {$LL.login.input.name.placeholder()}
            </span>
            <!-- svelte-ignore a11y-autofocus -->
            <input
                type="text"
                name="fname"
                data-testid="loginSceneNameInput"
                placeholder={$LL.login.input.name.placeholder()}
                class="w-52 md:w-96 h-12 text text-center bg-contrast rounded border border-solid border-white/20 mt-4 mb-0"
                autofocus
                maxlength={MAX_USERNAME_LENGTH}
                bind:value={name}
                disabled={isOauthUsernameLocked}
                readonly={isOauthUsernameLocked}
                on:keypress={() => {
                    startValidating = true;
                }}
                class:border-danger={(name.trim() === "" && startValidating) || errorName !== ""}
            />
            {#if isOauthUsernameLocked}
                <p class="text-xs text-white/70 pt-2 mb-0">
                    Your Virtual Campus name is managed by your 1122 profile.
                </p>
            {/if}
            {#if (name.trim() === "" && startValidating) || errorName !== ""}
                <p class="err text-xs text-danger italic pt-2 mb-0">
                    {#if errorName}{errorName}{:else}{$LL.login.input.name.empty()}{/if}
                </p>
            {/if}
        </section>
        <section
            class="action flex h-fit justify-center m-0"
            class:opacity-50={(name.trim() === "" && startValidating) || errorName !== ""}
        >
            <button
                type="submit"
                disabled={(name.trim() === "" && startValidating) || errorName !== ""}
                class="mt-4 w-52 md:w-96 bold text-center block btn btn-secondary btn-lg loginSceneFormSubmit"
                >{$LL.login.continue()}</button
            >
        </section>
        {#if legalString}
            <section class="terms-and-conditions h-fit text-center w-full">
                <p class="text-white text-xs italic opacity-50">
                    {@html $LL.login.terms({
                        links: legalString,
                    })}
                </p>
            </section>
        {/if}
    </div>
</form>
<div
    class="absolute left-0 top-0 w-full h-full z-20 bg-contrast opacity-80"
    style={getBackgroundColor() != undefined ? `background-color: ${getBackgroundColor()};` : ""}
/>
<div class="absolute left-0 top-0 w-full h-full bg-cover z-10" style="background-image: url('{sceneBg}');" />
