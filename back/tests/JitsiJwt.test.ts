import { webcrypto } from "node:crypto";
import { jwtVerify, decodeProtectedHeader } from "jose";
import { describe, expect, it } from "vitest";
import type { GameRoom } from "../src/Model/GameRoom";
import type { User } from "../src/Model/User";
import { SocketManager } from "../src/Services/SocketManager";

const secret = "1122-local-jitsi-test-secret";
const issuer = "1122-virtual-campus";
const jitsiUrl = "meet.1122.localhost";
const roomName = "1122-local-jitsi-test";

Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
});

function roomWithModeratorTag(moderatorTag?: string): GameRoom {
    return {
        getJitsiSettings: () => ({
            url: jitsiUrl,
            iss: issuer,
            secret,
        }),
        getModeratorTagForJitsiRoom: async () => moderatorTag,
    } as unknown as GameRoom;
}

function userWithTags(tags: string[]): User {
    return {
        id: "user-1",
        name: "Student One",
        tags,
    } as unknown as User;
}

async function createPayload(tags: string[], moderatorTag?: string) {
    const manager = new SocketManager();
    const answer = await manager.handleQueryJitsiJwtMessage(roomWithModeratorTag(moderatorTag), userWithTags(tags), {
        jitsiRoom: roomName,
    });

    const verified = await jwtVerify(answer.jwt, new TextEncoder().encode(secret), {
        audience: "jitsi",
        issuer,
        subject: jitsiUrl,
    });

    return {
        answer,
        header: decodeProtectedHeader(answer.jwt),
        payload: verified.payload as Record<string, unknown>,
    };
}

describe("Jitsi JWT generation", () => {
    it("creates a participant token for a regular learner", async () => {
        const { answer, header, payload } = await createPayload([]);

        expect(answer.url).toBe(jitsiUrl);
        expect(header.alg).toBe("HS256");
        expect(payload.aud).toBe("jitsi");
        expect(payload.iss).toBe(issuer);
        expect(payload.sub).toBe(jitsiUrl);
        expect(payload.room).toBe(roomName);
        expect(payload.moderator).toBe(false);
        expect(payload.context).toMatchObject({
            user: {
                id: "user-1",
                name: "Student One",
                moderator: false,
            },
        });
        expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it("sets both moderator claim locations for admin users", async () => {
        const { payload } = await createPayload(["admin"]);

        expect(payload.moderator).toBe(true);
        expect(payload.context).toMatchObject({
            user: {
                moderator: true,
            },
            features: {
                livestreaming: true,
                recording: true,
            },
        });
    });

    it("sets moderator rights for the map jitsiRoomAdminTag", async () => {
        const { payload } = await createPayload(["staff"], "staff");

        expect(payload.moderator).toBe(true);
        expect(payload.context).toMatchObject({
            user: {
                moderator: true,
            },
        });
    });

    it("does not set moderator rights when the required room tag is missing", async () => {
        const { payload } = await createPayload(["learner"], "staff");

        expect(payload.moderator).toBe(false);
        expect(payload.context).toMatchObject({
            user: {
                moderator: false,
            },
        });
    });

    it("fails when no Jitsi signing secret is configured", async () => {
        const manager = new SocketManager();
        await expect(
            manager.handleQueryJitsiJwtMessage(
                {
                    getJitsiSettings: () => ({ url: jitsiUrl, iss: issuer }),
                } as unknown as GameRoom,
                userWithTags([]),
                { jitsiRoom: roomName }
            )
        ).rejects.toThrow("SECRET_JITSI_KEY");
    });
});
