export function getOAuthUsernameForLogin(
    enableOpenID: boolean,
    getOAuthUsername: () => string | undefined
): string | undefined {
    const oauthUsername = getOAuthUsername();
    if (oauthUsername) {
        return oauthUsername;
    }
    return enableOpenID ? oauthUsername : undefined;
}

export function isOAuthUsernameLocked(oauthUsername: string | undefined): boolean {
    return Boolean(oauthUsername);
}

export function resolveLoginSceneSubmittedName(name: string, oauthUsername: string | undefined): string {
    return isOAuthUsernameLocked(oauthUsername) ? oauthUsername ?? "" : name.trim();
}
