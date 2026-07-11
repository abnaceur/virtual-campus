import {generateConfig} from "@workadventure/eslint-config";

export default [
    ...generateConfig(import.meta.dirname),
    {
        rules: {
            "@typescript-eslint/no-unsafe-call": "off",
            "@typescript-eslint/restrict-plus-operands": "off",
            "@typescript-eslint/no-unsafe-assignment": "off",
            "@typescript-eslint/no-unsafe-return": "off",
            "@typescript-eslint/no-unsafe-member-access": "off",
            "@typescript-eslint/restrict-template-expressions": "off",
            "@typescript-eslint/no-unsafe-argument": "off",

            "listeners/no-missing-remove-event-listener": "error",
            "listeners/matching-remove-event-listener": "error",
            "listeners/no-inline-function-event-listener": "error",

            // Uncomment this to detect circular dependencies in imports
            // It is slow (~7 minutes) but is really helpful to detect architectural issues
            // TODO: solve these issues one by one and then enable this rule in CI only
            //"import/no-cycle": [2, { "maxDepth": 5, "ignoreExternal": true }],
        }
    },
    {
        files: ["src/pusher/1122/admin/Admin1122ExportService.ts"],
        rules: {
            "listeners/no-missing-remove-event-listener": "off",
            "listeners/no-inline-function-event-listener": "off",
        },
    },
    {
        files: ["src/pusher/1122/db/repositories/InMemoryAnalyticsRepository.ts"],
        rules: {
            "no-await-in-loop": "off",
            "@typescript-eslint/require-await": "off",
        },
    },
    {
        files: ["src/pusher/1122/db/repositories/PostgresAnalyticsRepository.ts"],
        rules: {
            "no-await-in-loop": "off",
        },
    },
    {
        files: ["tests/pusher/1122AdminApi.test.ts"],
        rules: {
            "@typescript-eslint/require-await": "off",
            "no-promise-executor-return": "off",
            "require-yield": "off",
        },
    },
    {
        files: ["tests/pusher/1122PostgresAnalytics.test.ts"],
        rules: {
            "@typescript-eslint/consistent-type-imports": "off",
        },
    },
];
