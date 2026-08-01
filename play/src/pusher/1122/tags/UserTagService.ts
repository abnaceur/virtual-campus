import type { CampusTagDefinition } from "../analytics/AnalyticsTypes";
import { analyticsRepository } from "../db/Database";

const SLUG_PATTERN = /^[a-z0-9-]+$/;
const HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export class UserTagService {
    public async getAvailableTags(): Promise<CampusTagDefinition[]> {
        const tags = await analyticsRepository.listTagDefinitions();
        return tags.filter((tag) => tag.active);
    }

    public async getAllTags(): Promise<CampusTagDefinition[]> {
        return analyticsRepository.listTagDefinitions();
    }

    public async getTag(slug: string): Promise<CampusTagDefinition | undefined> {
        return analyticsRepository.getTagDefinition(slug);
    }

    public async createTag(
        input: Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">,
        adminUser?: string
    ): Promise<CampusTagDefinition> {
        this.assertValidDefinition(input);
        const existing = await analyticsRepository.getTagDefinition(input.slug);
        if (existing) {
            throw new Error("TAG_ALREADY_EXISTS");
        }
        await analyticsRepository.upsertTagDefinition(input);
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "tag-created",
            targetType: "tag",
            targetId: input.slug,
            after: input,
            createdAt: new Date(),
        });
        return (await analyticsRepository.getTagDefinition(input.slug)) as CampusTagDefinition;
    }

    public async updateTag(
        slug: string,
        patch: Partial<Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount" | "slug">>,
        adminUser?: string
    ): Promise<{ before: CampusTagDefinition; after: CampusTagDefinition }> {
        const existing = await analyticsRepository.getTagDefinition(slug);
        if (!existing) {
            throw new Error("TAG_NOT_FOUND");
        }
        const updated = {
            ...existing,
            ...patch,
            slug: existing.slug,
        };
        this.assertValidDefinition(updated);
        await analyticsRepository.upsertTagDefinition(updated);
        const fresh = (await analyticsRepository.getTagDefinition(slug)) as CampusTagDefinition;
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "tag-updated",
            targetType: "tag",
            targetId: slug,
            before: existing,
            after: fresh,
            createdAt: new Date(),
        });
        return { before: existing, after: fresh };
    }

    public async deleteTag(slug: string, adminUser?: string): Promise<void> {
        const existing = await analyticsRepository.getTagDefinition(slug);
        if (!existing) {
            throw new Error("TAG_NOT_FOUND");
        }
        if (existing.system) {
            throw new Error("SYSTEM_TAG_CANNOT_BE_DELETED");
        }
        if (existing.usageCount > 0) {
            await analyticsRepository.upsertTagDefinition({ ...existing, active: false });
            await analyticsRepository.addAuditLog({
                adminUserUuid: adminUser,
                action: "tag-deactivated",
                targetType: "tag",
                targetId: slug,
                before: existing,
                after: { ...existing, active: false },
                createdAt: new Date(),
            });
            return;
        }
        await analyticsRepository.deleteTagDefinition(slug);
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "tag-deactivated",
            targetType: "tag",
            targetId: slug,
            before: existing,
            createdAt: new Date(),
        });
    }

    public async validateTag(slug: string): Promise<CampusTagDefinition> {
        if (!SLUG_PATTERN.test(slug)) {
            throw new Error("INVALID_TAG_SLUG");
        }
        const tag = await analyticsRepository.getTagDefinition(slug);
        if (!tag) {
            throw new Error("TAG_NOT_FOUND");
        }
        if (!tag.active) {
            throw new Error("TAG_INACTIVE");
        }
        return tag;
    }

    public async assignTag(userUuid: string, tagSlug: string, adminUser?: string): Promise<void> {
        const tag = await this.validateTag(tagSlug);
        const current = await analyticsRepository.getActiveTags(userUuid);
        if (current.includes(tagSlug)) {
            throw new Error("TAG_ALREADY_ASSIGNED");
        }
        await analyticsRepository.assignTag({
            userUuid,
            tag: tagSlug,
            source: "admin",
            assignedBy: adminUser,
            assignedAt: new Date(),
            isActive: true,
        });
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "user-tag-assigned",
            targetType: "user",
            targetId: userUuid,
            after: { tag: tagSlug, visualBadgeEnabled: tag.visualBadgeEnabled, source: "admin-space" },
            createdAt: new Date(),
        });
        await this.syncLiveTagForUser(userUuid, tagSlug, true);
        if (tag.visualBadgeEnabled) {
            await this.syncLiveVisualTagForUser(userUuid, tagSlug);
        }
    }

    public async revokeTag(userUuid: string, tagSlug: string, adminUser?: string): Promise<void> {
        const tag = await analyticsRepository.getTagDefinition(tagSlug);
        if (!tag) {
            throw new Error("TAG_NOT_FOUND");
        }
        const current = await analyticsRepository.getActiveTags(userUuid);
        if (!current.includes(tagSlug)) {
            throw new Error("TAG_NOT_ASSIGNED");
        }
        await analyticsRepository.revokeTag(userUuid, tagSlug, adminUser);
        await analyticsRepository.addAuditLog({
            adminUserUuid: adminUser,
            action: "user-tag-removed",
            targetType: "user",
            targetId: userUuid,
            before: { tag: tagSlug, visualBadgeEnabled: tag.visualBadgeEnabled, source: "admin-space" },
            createdAt: new Date(),
        });
        await this.syncLiveTagForUser(userUuid, tagSlug, false);
        if (tag.visualBadgeEnabled) {
            await this.syncLiveVisualTagForUser(userUuid, tagSlug);
        }
    }

    public async getEffectiveTags(userUuid: string, oauthTags: string[] = []): Promise<string[]> {
        const [adminTags, definitions] = await Promise.all([
            analyticsRepository.getActiveTags(userUuid).catch((error) => {
                console.warn("1122 analytics: failed to load admin tags", error);
                return [];
            }),
            analyticsRepository.listTagDefinitions().catch(() => []),
        ]);
        const activeSlugs = new Set(definitions.filter((tag) => tag.active).map((tag) => tag.slug));
        return Array.from(new Set([...oauthTags, ...adminTags]))
            .filter((tag) => activeSlugs.size === 0 || activeSlugs.has(tag))
            .sort();
    }

    public async resolvePrimaryVisualTag(tagSlugs: string[]): Promise<CampusTagDefinition | undefined> {
        const definitions = await analyticsRepository.listTagDefinitions();
        const candidates = definitions.filter(
            (tag) => tag.visualBadgeEnabled && tag.active && tagSlugs.includes(tag.slug)
        );
        return candidates.sort((a, b) => {
            if (a.slug === "staff" && b.slug !== "staff") return -1;
            if (b.slug === "staff" && a.slug !== "staff") return 1;
            return a.sortOrder - b.sortOrder || a.label.localeCompare(b.label);
        })[0];
    }

    public async syncPredefinedTags(): Promise<void> {
        const { PREDEFINED_1122_TAGS } = await import("./TagDefinitions");
        await analyticsRepository.seedTagDefinitions(PREDEFINED_1122_TAGS);
    }

    public async syncLiveVisualTagForUser(userUuid: string, sourceTag: string): Promise<void> {
        const tags = await analyticsRepository.getActiveTags(userUuid);
        const primaryVisualTag = await this.resolvePrimaryVisualTag(tags);

        try {
            const { socketManager } = await import("../../services/SocketManager");
            socketManager.emitVisualTagLiveUpdate(
                userUuid,
                primaryVisualTag
                    ? {
                          slug: primaryVisualTag.slug,
                          label: primaryVisualTag.label.toUpperCase(),
                          color: primaryVisualTag.color,
                          textColor: primaryVisualTag.textColor,
                      }
                    : undefined
            );
            await analyticsRepository.addAuditLog({
                action: "visual-tag-live-update-sent",
                targetType: "user",
                targetId: userUuid,
                after: { tag: sourceTag, visualTag: primaryVisualTag?.slug ?? null },
                createdAt: new Date(),
            });
        } catch (error) {
            console.warn("1122 analytics: failed to push visual tag live update", error);
            await analyticsRepository.addAuditLog({
                action: "visual-tag-live-update-failed",
                targetType: "user",
                targetId: userUuid,
                after: { tag: sourceTag, error: error instanceof Error ? error.message : String(error) },
                createdAt: new Date(),
            });
        }
    }

    public async syncLiveTagForUser(userUuid: string, tag: string, assigned: boolean): Promise<void> {
        try {
            const { socketManager } = await import("../../services/SocketManager");
            socketManager.emitTagLiveUpdate(userUuid, tag, assigned);
        } catch (error) {
            console.warn("1122 analytics: failed to push tag live update", error);
        }
    }

    private assertValidDefinition(
        input: Omit<CampusTagDefinition, "usageCount" | "assignedUsersCount" | "onlineUsersCount">
    ): void {
        if (!SLUG_PATTERN.test(input.slug)) {
            throw new Error("INVALID_TAG_SLUG");
        }
        if (!input.label.trim()) {
            throw new Error("TAG_LABEL_REQUIRED");
        }
        if (!input.category.trim()) {
            throw new Error("TAG_CATEGORY_REQUIRED");
        }
        if (!HEX_PATTERN.test(input.color) || !HEX_PATTERN.test(input.textColor)) {
            throw new Error("INVALID_COLOR");
        }
    }
}

export const userTagService = new UserTagService();
