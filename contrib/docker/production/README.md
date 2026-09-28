# 1122 production operations

This release starts from reviewed revision `8e40320e98322f8efbcead41239c4bb5564ec1f9`.
Use the release branch commit plus its image lock; never mix upstream back/uploader/map-storage images with this fork.
See `DEPLOYMENT-STATUS.md` for actual acceptance results and outstanding gates.

## Host and DNS

Target: `192.0.2.25`. The inspected host is `srv2006429`, Ubuntu 26.04.1 LTS,
16 GiB RAM, 193 GiB disk. Docker 29.1.3 and Compose 2.40.3 were installed here.
There was no prior Docker deployment or listening web workload.

All three A records must point to the target before starting Traefik:

- `campus.1122.academy`: campus, guard, map files, websocket and service paths.
- `admin-campus.1122.academy`: separate local Admin Space authentication, selected by operator.
- `meet.1122.academy`: private JWT Jitsi web and XMPP websocket.

`admin.1122.academy` belongs elsewhere and is not used. No maps hostname is required.
Allow public 80/tcp, 443/tcp and 10000/udp in host and provider firewalls. Restrict
22/tcp to operator source addresses. The host rule currently permits the observed
SSH source `203.146.170.174`; update this before connecting from another network.
Hostinger firewall configuration needs separate provider-console verification.
Databases, Redis, gRPC, XMPP and internal web listeners have no published ports.
Docker-published ports bypass some UFW rules; only the three intended ports are published.

## Initial deployment and updates

Run from the repository root as the deployment operator:

```sh
python3 scripts/production-init.py  # first install only; refuses overwrite
chmod 600 contrib/docker/.env.production
# Edit verified endpoints/client credentials in a private terminal, never in Git.
./scripts/production-compose.sh config --quiet
./scripts/production-compose.sh build
./scripts/production-compose.sh pull reverse-proxy redis virtual-campus-db icon prosody jicofo jvb jitsi-web
./scripts/production-compose.sh up -d redis virtual-campus-db
./scripts/production-compose.sh up -d back map-storage uploader icon admin-space oauth-guard maps
./scripts/production-compose.sh up -d play
# Verify migrations and app readiness before public launch.
./scripts/production-compose.sh up -d prosody jicofo jvb jitsi-web reverse-proxy
./scripts/production-admin.sh
python3 scripts/production-lock-images.py
```

Keep `COMPOSE_PROJECT_NAME=1122-campus` and all volume names unchanged on this host.
On an existing installation discover its project name first. Never run `down -v`.
Set `RELEASE_REVISION` to the complete committed source SHA before building each release.
The `production/releases/<sha>/images.json` override captures registry digests or
local image IDs without environment secrets. Use it for immutable recreation:

```sh
docker compose --env-file contrib/docker/.env.production \
  -f contrib/docker/docker-compose.prod.yaml \
  -f contrib/docker/production/releases/RELEASE_SHA/images.json up -d --no-build
```

All third-party service images and Node/nginx build bases are digest-pinned.
Archive built images with `docker image save` before pruning; local image IDs are
immutable but require the images to remain locally or be loaded from the archive.
The lockfile-built OAuth image preloads `claim-normalizer.js`; it installs nothing at startup.
Logs rotate at 10 MiB × 3 per container. Restarts use `unless-stopped`.

## Identities, OAuth and moderation

`production-admin.sh` reads the password twice without echo and pipes it on stdin;
no password appears in arguments, environment, Git, or script output. It bcrypt-hashes
at cost 12, upserts the named SUPER_ADMIN, activates it, requires first-login change,
and invalidates existing local admin sessions. Run it explicitly for recovery/rotation.
Normal application startup never creates or resets a password.

The campus identity is separate. With `GATEWAY_AUTH_ENABLED=true`, `/anonymLogin`
issues a signed campus token for `gateway:<provider ID>` from guard-verified headers;
`/me` refreshes that identity, and websocket upgrades reject tokens for a different
Gateway session. No Gateway role or client-supplied tag grants moderator rights.
This mode requires the forward-auth boundary and unexposed pusher ports.

The Gateway deployment at `192.0.2.25` was inspected on 2026-09-28. Its issuer is
`https://api.1122.academy`; discovery confirms `/v1/oauth/authorize`,
`/v1/oauth/token` and `/v1/oauth/userinfo` on that host. Its login UI is
`https://intra.1122.academy/login`. The deployed API redirects signed-out users to
its own `/login`; merge `gateway-login-route.yaml` into the Gateway's existing
`deploy/traefik/dynamic.yml` to route that request to the UI while preserving the
OAuth redirect query. This was applied without replacing other Gateway routes.
Reverify discovery and routing when the Gateway changes. Register a production authorization-code client with
S256 PKCE, scopes `openid profile email cursus`, and exactly
`https://campus.1122.academy/oauth/callback`. Use the registered token authentication
method. Configure a second service application with only `client_credentials`,
`cursus.read.any` scope and direct permission; do not reuse the browser client.

Set the verified values in the private environment, recreate admin-space/oauth-guard,
and run the explicit operation below to update an already-seeded database:

```sh
./scripts/production-compose.sh exec -T admin-space node configure-production.js
```

Alternatively save OAuth and Gateway configuration through Admin Space. Existing
admin-managed settings override environment defaults, so editing `.env` alone does
not update them. Runtime publication is atomic and reloadable. Cookies are scoped
to the campus host; local admin cookies remain separate. Test full PKCE/consent/callback
and disabled-user denial, then test and run Gateway cursus synchronization.

After the named person signs into the campus, locate the exact Gateway-derived UUID
in Admin Space → Users, verify its email, and assign only that user the `admin` tag.
Reconnect the campus session. Verify the server-issued meeting JWT has issuer
`1122-virtual-campus`, audience `jitsi`, correct room/subdomain, and both moderator
claims true. A normal learner must have false claims and no host controls.
Never assign the tag globally or infer campus identity from the local admin row.

Prosody enforces JWT authentication and rejects empty tokens/guests. Its
`token_affiliation` module consumes `context.user.moderator`. Jicofo automatic
ownership and its separate authentication-based owner promotion are disabled;
Prosody remains the authentication boundary. This avoids granting every valid JWT
holder host privileges. See the pinned upstream [Prosody module](https://github.com/jitsi/jitsi-meet/blob/stable/jitsi-meet_10978/resources/prosody-plugins/mod_token_affiliation.lua)
and [Jicofo configuration](https://github.com/jitsi/docker-jitsi-meet/blob/stable-10978/jicofo/rootfs/defaults/jicofo.conf).

## Map and media scope

The canonical bundled map is `maps/1122-maps/my-map/map-1122-campus.json` and its
`src/assets` directory. The production image copies only those public files,
independently of the root submodule. Public URL:
`https://campus.1122.academy/maps/1122-maps/map-1122-campus.json`.
Start room: `/_/global/campus.1122.academy/maps/1122-maps/map-1122-campus.json`.
The seeder migrates the known stale default URL and preserves custom map records.
Production explicitly enables `ALLOW_DEFAULT_MAP_WITHOUT_CURSUS=true` in Admin
Space. Signed-in users without an active cursus claim can enter the default map;
assigned cursus maps retain their normal selection rules. This does not bypass
Gateway authentication or grant moderator tags. Other deployments remain strict
unless they explicitly enable this option.
The production map uses the complete 31 × 51 office layout from the tracked
`my-map/map.json`, with 1122 metadata and private meeting/lounge zones. The former
`map-1122-campus.json` was an empty shell with invalid tile-layer lengths; it has
been replaced. Existing attribution and license files are preserved. The missing
script reference is removed, the preview is served, and all assets are same-origin.

Launch scope is four-person proximity bubbles plus separate Jitsi rooms. LiveKit
and Coturn are not deployed. There is no tested larger-bubble capacity or universal
restricted-network connectivity. Two local automated browsers do not establish a
remote media or concurrency limit; require real remote microphone/camera tests and
monitor RAM/CPU/JVB packet loss before selecting a supported load.

## Secrets and certificates

Secret names: `SECRET_KEY`, `ADMIN_SESSION_SECRET`, `ADMIN_ENCRYPTION_KEY`,
`ADMIN_INTERNAL_TOKEN`, `VC_ADMIN_API_TOKEN`, `MAP_STORAGE_API_TOKEN`, `SESSION_SECRET`,
`VC_ANALYTICS_HASH_SECRET`, `VC_ANALYTICS_DB_PASSWORD`, `SECRET_JITSI_KEY`,
`JICOFO_AUTH_PASSWORD`, `JVB_AUTH_PASSWORD`, `OPENID_CLIENT_SECRET`, `GATEWAY_CLIENT_SECRET`.
Each generated secret is independent. The admin password is unrelated to Jitsi's
service passwords. Keep the encryption key with the database backup: losing it
makes saved OAuth/Gateway credentials unreadable. A populated Compose config also
contains secrets; use `config --quiet` and never publish its rendered output.

Traefik uses only `myresolver`, ACME HTTP-01 and persistent `letsencrypt/acme.json`
(mode 600, directory 700), with automatic renewal and HTTP redirects. Port 80 must
remain reachable. The Docker socket is mounted read-only; socket access still
confers substantial host access, so only Traefik mounts it. No dashboard is enabled.
The old tracked ACME file and populated OAuth environment files were removed from
the release; new independent secret/certificate state is used. Git history is not rewritten.

## Backup, restore and rollback

Required state: admin-data, oauth-runtime, virtual-campus-db-data, redisdata,
map-storage-data, every jitsi-* volume, private environment, ACME directory and image
locks. The backup command stops the stack for consistency and restarts only the
services that were previously running. Schedule a maintenance window.

```sh
python3 scripts/production-backup.py --recipient /root/1122-recovery/age.pub \
  --output /root/1122-backups/release-backup.tar.age
python3 scripts/production-verify-restore.py --identity /root/1122-recovery/age.key \
  /root/1122-backups/release-backup.tar.age
```

The verifier decrypts in a private temporary directory, checks SQLite integrity,
secret decryption, runtime config, isolated PostgreSQL and Redis startup, analytics
tables and map/Jitsi/ACME state, then destroys disposable containers and plaintext.
It publishes no ports and uses `--network none`. Copy encrypted backups off-host and
store the recovery identity separately in operator-controlled secret storage; local
copies alone do not protect against losing the VPS.

Before an update retain the prior commit, image lock/image archive and a consistent
pre-migration backup. Roll back by stopping the new release, restoring all volumes
and private config from that backup, checking out the prior commit, and starting
its locked images. Do not start old code on a migrated database without a tested
compatibility path. There was no prior deployed stack on this VPS; a rollback to a
prior production release cannot be claimed until one exists. Verify a same-release
restore now and rehearse the next upgrade/rollback in an isolated project first.

## Acceptance gates

- Valid HTTPS and HTTP redirects for every actual hostname, map tiles and assets,
  browser movement, no mixed content, and two distinct campus websocket sessions.
- Named local admin login forces password change; unauthenticated admin/API denied.
- Real Gateway PKCE callback, disabled-user denial, least-privilege cursus sync,
  named campus moderator and ordinary learner meeting controls.
- Two remote browsers exchange mic/camera over this JVB's UDP 10000, with no public
  Jitsi fallback. Check the selected ICE pair and received audio/video counters.
- PostgreSQL migrations exist and attendance/tags survive restart. Production sets
  `VC_ANALYTICS_REQUIRED=true`, which stops pusher on failed startup migration instead
  of silently accepting in-memory persistence.
- Restore verification, off-host secret recovery, version-compatible rollback,
  host reboot and repeated health/TLS/browser checks. Never count a scheduled reboot
  as a completed reboot.

Useful checks: `production-compose.sh ps`, private service logs, `free -m`, `df -h`,
`docker stats --no-stream`, and PostgreSQL table/attendance counts. Do not print
JWTs, session cookies, client secrets, hashes, database dumps or ACME contents.

## Remote diagnostics and post-boot verification

`production-jitsi-browser.cjs` supports a remote browser host without copying the
Jitsi signing secret. On the campus host, set `JITSI_DIAGNOSTIC_EXPORT_FILE` to a
new path outside the repository and run the script with Playwright available via
`NODE_PATH`. Securely copy that 0600 file and the script to the remote host, then
run with `JITSI_DIAGNOSTIC_TOKEN_FILE` pointing to it and
`JITSI_EXPECTED_MEDIA_IP=192.0.2.25`. The diagnostic tokens expire after five
minutes. Delete them after testing. This verifies synthetic media and diagnostic
roles; it does not replace the named Gateway user's meeting test.

Install `1122-campus-postboot.service` in `/etc/systemd/system`, reload systemd,
and enable it before reboot verification. It records the boot ID, all service
health states, trusted HTTPS checks and persistent analytics table count in
`/var/lib/1122-campus/deployment-health.json`. The script can also run manually:
`python3 scripts/production-health.py`. Compare boot IDs before and after reboot;
a pre-reboot PASS is not evidence that reboot verification passed.

Encrypted off-host copies are in `/root/1122-campus-backups` on the Gateway host.
`recovery-identity-for-gateway.age` wraps the campus age recovery identity to that
host's SSH Ed25519 public key. Recovery requires the corresponding protected
`/etc/ssh/ssh_host_ed25519_key`. Key unwrap and backup decryption were tested there;
no unencrypted copy of the campus recovery identity was left on that host. Keep
an additional operator-controlled recovery copy and preserve the Gateway host
key when rebuilding that server.

For an isolated rollback rehearsal, add `--check-app` to the restore verifier. It
starts the archived Admin Space, back, map-storage and play images with the
restored PostgreSQL/Redis data on an internal Docker network, without public
ports. With `--check-probe`, it also confirms attendance survives application
startup/migrations. This passed for release
`f128126468056bfff99f9f22a210fe0ef044d9ae`; it is separate from changing live traffic
to an earlier release. The earlier release's incomplete map is not a launch fallback.
