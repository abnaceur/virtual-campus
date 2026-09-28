/** Only enable behind the production forward-auth router, with no public pusher port. */
export interface GatewayIdentity {
    identifier: string;
    email: string;
    username: string;
}

export function gatewayIdentityFromHeaders(header: (name: string) => string | undefined): GatewayIdentity {
    const id = header("x-user-id")?.trim();
    const email = header("x-user-email")?.trim();
    const username = header("x-user-username")?.trim() || header("x-user-name")?.trim() || email;
    if (!id || id.length > 256 || !email || !email.includes("@") || email.length > 320 || !username) {
        throw new Error("Authenticated Gateway identity is required");
    }
    if ([id, email, username].some((value) => /[\u0000-\u001f\u007f]/.test(value))) {
        throw new Error("Invalid Gateway identity");
    }
    return { identifier: `gateway:${encodeURIComponent(id)}`, email, username: username.slice(0, 256) };
}

export function assertGatewayTokenIdentity(
    token: { identifier: string; gatewayAuthenticated?: boolean } | null,
    identity: GatewayIdentity
): void {
    if (!token?.gatewayAuthenticated || token.identifier !== identity.identifier) {
        throw new Error("Campus token does not match the authenticated Gateway session");
    }
}
