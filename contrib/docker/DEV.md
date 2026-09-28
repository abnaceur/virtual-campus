# 1122 Virtual Campus Local Development

This stack is the source-code development setup for the 1122 Virtual Campus.

Use [`docker-compose.dev.yaml`](./docker-compose.dev.yaml) when you want to add features, edit code, or validate local changes. It mounts the repository source code into development containers and runs the same development commands used by the root [`docker-compose.yaml`](../../docker-compose.yaml).

For `play`, the container runs the same underlying dev sub-processes as the standard local workflow, but skips `svelte-check --watch` because that watcher is unstable in this Docker-mounted setup and can stop the whole container without affecting application runtime.

Use [`docker-compose.prod.yaml`](./docker-compose.prod.yaml) only for deployment-style environments. It runs prebuilt WorkAdventure images and is not suitable for day-to-day feature development.

## What this stack runs

- Traefik at `https://traefik.1122.localhost`
- 1122 Admin Space at `https://admin.1122.localhost`
- Client-facing OAuth guard configured by the Admin Space
- Source-mounted `play`, `back`, `map-storage`, `uploader`, and `messages` services
- Redis and icon service
- PostgreSQL `virtual-campus-db` for 1122 attendance, tags, audit logs, and interaction analytics
- A local `maps` host for `START_ROOM_URL=/_/global/maps.1122.localhost/1122-maps/map-1122-campus.json`
- Local Jitsi (`jitsi-web`, `prosody`, `jicofo`, `jvb`) exposed at `https://meet.1122.localhost`

## Start

From the repository root:

```bash
./scripts/dev-up.sh
```

The script will:

- check that Docker is running
- create `contrib/docker/.env.dev` from `contrib/docker/.env.dev.template` if needed
- generate a local wildcard TLS certificate at `contrib/docker/certs/` if needed
- validate the compose file
- start the full local stack

The default development template disables Matrix chat integration because this local stack does not include a Matrix server. You can re-enable chat later by editing `contrib/docker/.env.dev` and adding the Matrix services and variables you need.

## Stop

```bash
./scripts/dev-down.sh
```

## Logs

```bash
./scripts/dev-logs.sh
```

Tail only selected services:

```bash
./scripts/dev-logs.sh play back map-storage
```

## Recreate Containers

Use this after base image changes or when you want all containers recreated:

```bash
./scripts/dev-rebuild.sh
```

## Local URLs

- `https://play.1122.localhost`
- `https://admin.1122.localhost`
- `https://front.1122.localhost`
- `https://api.1122.localhost`
- `https://room-api.1122.localhost`
- `https://map-storage.1122.localhost`
- `https://uploader.1122.localhost`
- `https://icon.1122.localhost`
- `https://maps.1122.localhost`
- `https://meet.1122.localhost`
- `https://traefik.1122.localhost`

Port `80` stays enabled only to redirect local HTTP requests to HTTPS.

## Authentication

The Admin Space has its own local authentication and never redirects administrators to 1122 Intranet. Startup does not create an administrator. The explicit bootstrap command creates or updates:

- email: `abdeljalil@1122.academy`
- password: set explicitly with the non-echoing `scripts/production-admin.sh` bootstrap command
- role: `SUPER_ADMIN`

The account must set a new password on first login. For the development stack run:

```sh
CAMPUS_ENV_FILE=.env.dev CAMPUS_COMPOSE_FILE=docker-compose.dev.yaml ./scripts/production-admin.sh
```

The command reads the password without echo; restarts never reset it.

Campus user authentication is separate. OAuth is disabled initially, so the public campus displays a branded login-disabled page. Sign in to the Admin Space, open **Intranet OAuth**, enter the client created in 1122 Gateway, and enable it. The guard reads the generated runtime configuration on every request and falls back to environment variables only for missing values. No restart is required after an Admin save; changing the session secret invalidates existing campus sessions.

Successful Intranet logins create or update the user's campus profile. A blocked or inactive campus user cannot enter the campus.

## 1122 Admin Analytics

The pusher exposes the 1122 admin and reporting API under:

```text
https://play.1122.localhost/api/1122/admin
```

The dev stack starts a PostgreSQL service named `virtual-campus-db` and passes `VC_ANALYTICS_DB_URL` to `play`. On pusher startup, the analytics layer runs the migration in `play/src/pusher/1122/db/migrations/` and records:

- live sessions and attendance sessions
- daily attendance rollups
- admin-assigned tags such as `staff`
- sanitized interaction events
- admin audit logs

Analytics writes are asynchronous and non-blocking. If PostgreSQL is temporarily unavailable, pusher logs the problem and falls back to in-memory analytics so users can still enter the campus.

Useful local checks:

```bash
curl -k https://play.1122.localhost/api/1122/admin/dashboard/summary
curl -k https://play.1122.localhost/api/1122/admin/live-users
curl -k "https://play.1122.localhost/api/1122/admin/attendance/export" | head
```

To disable analytics during a local debugging session, set this in `contrib/docker/.env.dev`:

```env
VC_ANALYTICS_ENABLED=false
```

## Local HTTPS

`./scripts/dev-up.sh` generates a self-signed wildcard certificate for `*.1122.localhost` at:

- `contrib/docker/certs/dev-cert.pem`
- `contrib/docker/certs/dev-key.pem`

Traefik terminates TLS on port `443` and redirects port `80` to HTTPS.

If you want the browser warning to disappear, import `contrib/docker/certs/dev-cert.pem` into your local trust store. Until then, CLI checks should use `curl -k` for the HTTPS endpoints.

## Local Jitsi

The development stack includes a local Jitsi deployment that follows the official `docker-jitsi-meet` service split:

- `jitsi-web`
- `prosody`
- `jicofo`
- `jvb`

1122 Virtual Campus is configured with:

- `JITSI_URL=meet.1122.localhost`
- `JITSI_PRIVATE_MODE=false`

The HTTPS UI is routed through Traefik at `https://meet.1122.localhost`.

The WebRTC media bridge still needs UDP on port `10000`, so `jvb` publishes `10000/udp` directly on the host.

## Where To Edit Code

- `play` source: [play](/home/abn/project/1122-virtual-campus/play)
- `back` source: [back](/home/abn/project/1122-virtual-campus/back)
- `map-storage` source: [map-storage](/home/abn/project/1122-virtual-campus/map-storage)
- `uploader` source: [uploader](/home/abn/project/1122-virtual-campus/uploader)
- Admin Space source: `contrib/docker/admin-space`
- Client OAuth guard source: `contrib/docker/oauth-gateway`
- Brand source assets: `1122-assets`
Because the repository is mounted into the containers, code changes are picked up by the development processes running inside `play`, `back`, `map-storage`, `uploader`, and `messages`.

## Branding and upstream compatibility

Visible product branding is 1122. Browser metadata, the client login/loading views, OAuth pages, error pages, favicons, and Admin Space use assets copied from `1122-assets/`.

The codebase remains a WorkAdventure fork. Internal package names, imports, protocol names, upstream Docker images, compatibility identifiers, licences, and documentation that explains the upstream base intentionally retain their technical names.
