import { analyticsRepository } from "../db/Database";

const ALLOWED_TAGS = new Set(["staff", "admin", "student", "guest", "mentor", "visitor"]);

export class UserTagService {
    public async getEffectiveTags(userUuid: string, oauthTags: string[] = []): Promise<string[]> {
        const adminTags = await analyticsRepository.getActiveTags(userUuid).catch((error) => {
            console.warn("1122 analytics: failed to load admin tags", error);
            return [];
        });
        return Array.from(new Set([...oauthTags, ...adminTags])).sort();
    }

    public async assignTag(userUuid: string, tag: string, adminUser?: string): Promise<void> {
        this.assertValidTag(tag);
        await analyticsRepository.assignTag({
            userUuid,
            tag,
            source: "admin",
            assignedBy: adminUser,
            assignedAt: new Date(),
            isActive: true,
        });
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "tag_assigned",
            targetType: "user",
            targetId: userUuid,
            after: { tag },
            createdAt: new Date(),
        });
    }

    public async revokeTag(userUuid: string, tag: string, adminUser?: string): Promise<void> {
        this.assertValidTag(tag);
        await analyticsRepository.revokeTag(userUuid, tag, adminUser);
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "tag_removed",
            targetType: "user",
            targetId: userUuid,
            before: { tag },
            createdAt: new Date(),
        });
    }

    private assertValidTag(tag: string): void {
        if (!ALLOWED_TAGS.has(tag)) {
            throw new Error(`Unsupported 1122 user tag: ${tag}`);
        }
    }
}

export const userTagService = new UserTagService();
