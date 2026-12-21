import { describe, expect, it } from "vitest";
import { readForwardedOAuthIdentity } from "../../src/pusher/1122/auth/ForwardedOAuthIdentity";

function headers(values: Record<string, string>): (name: string) => string {
    return (name) => values[name] ?? "";
}

describe("forwarded OAuth identity", () => {
    it("maps the trusted Gateway identity and cursus context", () => {
        expect(
            readForwardedOAuthIdentity(
                headers({
                    "x-user-id": "9",
                    "x-user-username": "stustu",
                    "x-user-email": "student1@example.test",
                    "x-user-git-username": "stustu",
                    "x-user-cursus-id": "1",
                    "x-user-cursus-session-id": "5",
                    "x-user-cursus-role": "student",
                })
            )
        ).toEqual({
            userId: "9",
            username: "stustu",
            email: "student1@example.test",
            gitUsername: "stustu",
            cursusId: 1,
            cursusSessionId: 5,
            cursusRole: "student",
        });
    });

    it("rejects missing or non-Gateway user IDs", () => {
        expect(readForwardedOAuthIdentity(headers({ "x-user-username": "stustu" }))).toBeUndefined();
        expect(
            readForwardedOAuthIdentity(headers({ "x-user-id": "anonymous-uuid", "x-user-username": "stustu" }))
        ).toBeUndefined();
    });

    it("ignores invalid optional cursus identifiers", () => {
        expect(
            readForwardedOAuthIdentity(
                headers({
                    "x-user-id": "9",
                    "x-user-username": "stustu",
                    "x-user-cursus-id": "0",
                    "x-user-cursus-session-id": "not-a-number",
                })
            )
        ).toEqual({
            userId: "9",
            username: "stustu",
            email: undefined,
            gitUsername: undefined,
            cursusId: undefined,
            cursusSessionId: undefined,
            cursusRole: undefined,
        });
    });
});
