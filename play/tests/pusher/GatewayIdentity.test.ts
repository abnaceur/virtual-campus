import { describe, expect, it } from "vitest";
import { gatewayIdentityFromHeaders, assertGatewayTokenIdentity } from "../../src/pusher/services/GatewayIdentity";

describe("Gateway campus identity boundary", () => {
    const headers: Record<string, string> = {
        "x-user-id": "42", "x-user-email": "learner@example.test", "x-user-username": "learner",
    };
    const identity = gatewayIdentityFromHeaders((name) => headers[name]);
    it("uses stable provider ID independent of display name/email and grants no tags", () => {
        expect(identity.identifier).toBe("gateway:42");
        const updated = gatewayIdentityFromHeaders((name) => ({ ...headers, "x-user-email": "new@example.test" }[name]));
        expect(updated.identifier).toBe(identity.identifier);
        expect(identity).not.toHaveProperty("tags");
    });
    it("rejects missing, partial and control-character identities", () => {
        expect(() => gatewayIdentityFromHeaders(() => undefined)).toThrow();
        expect(() => gatewayIdentityFromHeaders((name) => name === "x-user-id" ? "42" : undefined)).toThrow();
        expect(() => gatewayIdentityFromHeaders((name) => name === "x-user-id" ? "42\n43" : headers[name])).toThrow();
    });
    it("rejects anonymous tokens and tokens belonging to another Gateway session", () => {
        expect(() => assertGatewayTokenIdentity(null, identity)).toThrow();
        expect(() => assertGatewayTokenIdentity({ identifier: "gateway:42" }, identity)).toThrow();
        expect(() => assertGatewayTokenIdentity({ identifier: "gateway:43", gatewayAuthenticated: true }, identity)).toThrow();
        expect(() => assertGatewayTokenIdentity({ identifier: "gateway:42", gatewayAuthenticated: true }, identity)).not.toThrow();
    });
});
