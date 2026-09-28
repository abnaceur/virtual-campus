# 1122 Virtual Campus Admin Space

This service provides local administrator authentication and management for campus users, administrator accounts, maps, OAuth client configuration, platform settings, and audit logs.

It is deliberately separate from client authentication: administrators use local hashed credentials; students and other campus users authenticate through the OAuth client configured in 1122 Gateway.

## Data and secrets

- SQLite data is stored at `ADMIN_DB_PATH`.
- OAuth client and session secrets are encrypted with `ADMIN_ENCRYPTION_KEY`.
- A generated OAuth runtime file is written to `OAUTH_RUNTIME_CONFIG` for `oauth-guard`.
- OAuth settings can be entered directly or initialized with Local host gateway, Shared Docker network, and Production presets. Preset values remain editable before saving.
- Secret values are masked in the UI and never returned by a public API.
- Change `ADMIN_SESSION_SECRET`, `ADMIN_ENCRYPTION_KEY`, and `ADMIN_INTERNAL_TOKEN` before production deployment.

Startup never creates a default-password administrator. Run `scripts/production-admin.sh` explicitly to create or rotate `abdeljalil@1122.academy` with a non-echoing password prompt. First-login password replacement is enforced, and normal restarts preserve the existing password. See `../production/README.md` for deployment and development overrides.

Brand source files live in `1122-assets/`. WorkAdventure remains the technical upstream base; compatibility-critical internal names are not product branding and remain unchanged.

See [the P2P OAuth setup guide](../OAUTH-P2P.md) for endpoint values, Docker networking, production configuration, and callback troubleshooting.
