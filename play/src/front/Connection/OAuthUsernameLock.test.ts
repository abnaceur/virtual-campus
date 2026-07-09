import { describe, expect, it } from "vitest";
import { getOAuthUsernameForLogin, isOAuthUsernameLocked, resolveLoginSceneSubmittedName } from "./OAuthUsernameLock";

describe("OAuth username login lock", () => {
    it("locks the login name only when OpenID has an OAuth username", () => {
        expect(getOAuthUsernameForLogin(true, () => "ada-git")).toBe("ada-git");
        expect(getOAuthUsernameForLogin(false, () => "ada-git")).toBeUndefined();
        expect(isOAuthUsernameLocked("ada-git")).toBe(true);
        expect(isOAuthUsernameLocked(undefined)).toBe(false);
    });

    it("submits the OAuth username even when the visible value is changed", () => {
        expect(resolveLoginSceneSubmittedName("manual-name", "ada-git")).toBe("ada-git");
        expect(resolveLoginSceneSubmittedName("  manual-name  ", undefined)).toBe("manual-name");
    });
});
