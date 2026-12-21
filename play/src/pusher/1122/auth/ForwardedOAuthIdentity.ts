export type ForwardedOAuthIdentity = {
    userId: string;
    username: string;
    email?: string;
    gitUsername?: string;
    cursusId?: number;
    cursusSessionId?: number;
    cursusRole?: string;
};

type HeaderReader = (name: string) => string | undefined;

export function readForwardedOAuthIdentity(readHeader: HeaderReader): ForwardedOAuthIdentity | undefined {
    const userId = cleanHeader(readHeader("x-user-id"));
    const username =
        cleanHeader(readHeader("x-user-username")) ??
        cleanHeader(readHeader("x-user-git-username")) ??
        cleanHeader(readHeader("x-user-name"));

    if (!userId || !/^\d+$/.test(userId) || !username) {
        return undefined;
    }

    return {
        userId,
        username,
        email: cleanHeader(readHeader("x-user-email")),
        gitUsername: cleanHeader(readHeader("x-user-git-username")),
        cursusId: positiveIntegerHeader(readHeader("x-user-cursus-id")),
        cursusSessionId: positiveIntegerHeader(readHeader("x-user-cursus-session-id")),
        cursusRole: cleanHeader(readHeader("x-user-cursus-role")),
    };
}

function cleanHeader(value: string | undefined): string | undefined {
    const cleaned = value?.trim();
    return cleaned ? cleaned : undefined;
}

function positiveIntegerHeader(value: string | undefined): number | undefined {
    const parsed = Number(cleanHeader(value));
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
