export const sanitizeUsername = (value: unknown): string | undefined => {
    if (typeof value !== "string") {
        return undefined;
    }

    const cleaned = value.trim();
    if (!cleaned) {
        return undefined;
    }

    return cleaned.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 32);
};

export const resolveOpenIDUsername = (
    profile: Record<string, unknown>,
    configuredClaim: string
): { username: string | undefined; gitUsername: string | undefined } => {
    const gitUsername = sanitizeUsername(profile.git_username);
    const emailPrefix = typeof profile.email === "string" ? profile.email.split("@")[0] : undefined;

    return {
        gitUsername,
        username:
            gitUsername ||
            sanitizeUsername(profile[configuredClaim]) ||
            sanitizeUsername(profile.preferred_username) ||
            sanitizeUsername(profile.username) ||
            sanitizeUsername(emailPrefix) ||
            sanitizeUsername(profile.sub),
    };
};
