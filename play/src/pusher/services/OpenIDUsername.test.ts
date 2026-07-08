import { describe, expect, it } from "vitest";
import { resolveOpenIDUsername, sanitizeUsername } from "./OpenIDUsername";

describe("OpenID username resolution", () => {
    it("always prefers git_username over the configured and standard claims", () => {
        expect(
            resolveOpenIDUsername(
                {
                    git_username: "marvin",
                    preferred_username: "student",
                    username: "other",
                    email: "email-name@1122.ae",
                    sub: "12",
                },
                "preferred_username"
            )
        ).toEqual({ username: "marvin", gitUsername: "marvin" });
    });

    it("uses the documented fallback order when git_username is absent", () => {
        expect(resolveOpenIDUsername({ preferred_username: "student", sub: "12" }, "missing").username).toBe("student");
        expect(resolveOpenIDUsername({ email: "student@1122.ae", sub: "12" }, "missing").username).toBe("student");
        expect(resolveOpenIDUsername({ sub: "12" }, "missing").username).toBe("12");
    });

    it("sanitizes and limits names to 32 characters", () => {
        expect(sanitizeUsername("  mar vin!  ")).toBe("mar_vin_");
        expect(sanitizeUsername("a".repeat(40))).toHaveLength(32);
        expect(sanitizeUsername("   ")).toBeUndefined();
    });
});
