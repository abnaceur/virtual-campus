import { analyticsRepository } from "../../db/Database";
import { PREDEFINED_1122_TAGS } from "../../tags/TagDefinitions";

export async function seed1122Tags(): Promise<void> {
    await analyticsRepository.seedTagDefinitions(PREDEFINED_1122_TAGS);
}
