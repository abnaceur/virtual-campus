import { afterEach, describe, expect, it, vi } from "vitest";

function setEnv(): void {
    process.env.SECRET_KEY = "test-secret";
    process.env.API_URL = "back:50051";
    process.env.MAP_STORAGE_API_TOKEN = "map-token";
    process.env.UPLOADER_URL = "http://uploader.test";
    process.env.ICON_URL = "http://icon.test";
    process.env.PUSHER_URL = "http://play.test";
    process.env.FRONT_URL = "http://front.test";
    process.env.ALLOWED_CORS_ORIGIN = "*";
    process.env.ADMIN_API_URL = "http://admin-space.test";
    process.env.ADMIN_API_TOKEN = "admin-api-secret";
    process.env.DISABLE_ANONYMOUS = "false";
}

function mockAxios404(): void {
    vi.doMock("axios", () => {
        const error = Object.assign(new Error("Request failed with status code 404"), {
            isAxiosError: true,
            response: { status: 404 },
        });
        return {
            default: {
                get: vi.fn(async () => Promise.reject(error)),
            },
            isAxiosError: (value: unknown) => Boolean((value as { isAxiosError?: boolean })?.isAxiosError),
        };
    });
}

describe("Admin API compatibility fallbacks", () => {
    afterEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        vi.doUnmock("axios");
    });

    it("uses local room access when admin-space does not implement /api/room/access", async () => {
        vi.resetModules();
        setEnv();
        mockAxios404();
        const { adminApi } = await import("../../src/pusher/services/AdminApi");

        const response = await adminApi.fetchMemberDataByUuid(
            "student-1",
            undefined,
            "https://play.test/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json",
            "127.0.0.1",
            [],
            undefined,
            "en"
        );

        expect(response).toMatchObject({
            status: "ok",
            userUuid: "student-1",
            isCharacterTexturesValid: true,
            characterTextures: [],
            isCompanionTextureValid: true,
        });
        expect(response.status === "ok" ? response.username : undefined).toBeUndefined();
    });

    it("uses bundled Woka data when admin-space does not implement /api/woka/list", async () => {
        vi.resetModules();
        setEnv();
        mockAxios404();
        const { adminWokaService } = await import("../../src/pusher/services/AdminWokaService");

        const response = await adminWokaService.getWokaList(
            "https://play.test/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json",
            "student-1"
        );

        expect(response?.woka.collections.length).toBeGreaterThan(0);
        expect(response?.body.collections.length).toBeGreaterThan(0);
    });

    it("forwards trusted cursus context on every map resolution request", async () => {
        vi.resetModules();
        setEnv();
        const get = vi.fn(() =>
            Promise.resolve({
                data: { redirectUrl: "https://play.test/_/global/maps.test/new-map.json" },
            })
        );
        vi.doMock("axios", () => ({
            default: { get },
            isAxiosError: () => false,
        }));
        const { adminApi } = await import("../../src/pusher/services/AdminApi");

        const response = await adminApi.fetchMapDetails(
            "https://play.test/_/global/maps.test/old-map.json",
            undefined,
            "en",
            { userId: "student-9", cursusSessionId: "5", authenticated: true }
        );

        expect(response).toEqual({ redirectUrl: "https://play.test/_/global/maps.test/new-map.json" });
        expect(get).toHaveBeenCalledWith(
            "http://admin-space.test/api/map",
            expect.objectContaining({
                headers: expect.objectContaining({
                    "X-User-ID": "student-9",
                    "X-User-Cursus-Session-ID": "5",
                    "X-User-Authenticated": "true",
                }),
                params: expect.objectContaining({
                    userId: "student-9",
                    primary_cursus_session_id: "5",
                }),
            })
        );
    });
});
