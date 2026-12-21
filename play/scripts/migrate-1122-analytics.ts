import { PostgresAnalyticsRepository } from "../src/pusher/1122/db/repositories/PostgresAnalyticsRepository";

const connectionString = process.env.VC_ANALYTICS_DB_URL;

if (!connectionString) {
    throw new Error("VC_ANALYTICS_DB_URL is required");
}

async function main(): Promise<void> {
    const repository = new PostgresAnalyticsRepository(connectionString as string);
    await repository.initialise();
    process.stdout.write("Virtual Campus analytics migrations are current.\n");
}

main().catch((error: unknown) => {
    process.stderr.write(
        `Virtual Campus analytics migration failed: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exit(1);
});
