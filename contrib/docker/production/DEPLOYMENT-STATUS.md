# Deployment verification record

Prepared from reviewed revision `8e40320e98322f8efbcead41239c4bb5564ec1f9` on branch
`deploy/production-1122-academy`. Deployed source revision: `dc97c9cbb870a69905936b6ddb0e18d3942a7cff`. Runtime image pins are recorded in
[`deployed-images.json`](./deployed-images.json) and the private release lock. This is not yet an accepted production launch.

## Invitation approval and attendance update on 2026-09-30

- Added invitation links with name entry and an admin-controlled waiting list.
  Requests have no Jitsi token until approved; rejected requests cannot join.
  Links expire after 24 hours or when the admin ends the meeting.
- Added the `meet_portal` module to an image extending pinned Jitsi Prosody.
  It checks approval at every portal-room admission and prevents ordinary campus
  tokens from bypassing approval in reserved `portal-` rooms. Campus rooms bypass
  this additional check and retain their existing behavior.
- Attendance is recorded from authenticated Prosody events and occupant snapshots,
  with disk-backed retry and SQLite persistence in `meet-admin-data`. Reports
  show self-reported names, UTC join/leave times and durations, including reconnects.
  Waiting/rejected requests that never joined are separate from attendance.
- Live browser acceptance passed admin login, guest waiting/approval/rejection,
  participant-only role, actual server-recorded joins/leaves, ordinary campus room
  creation, campus-token denial in portal rooms, meeting termination, admission-token
  reuse denial and logout. Diagnostic meetings were removed afterward.
- Two Node regression suites, three production config checks and the Lua admission/
  retry/rapid-leave regression passed. Two-browser synthetic audio/video exchange
  passed after deployment; this was on-host testing, not a new remote-network test.
- Prosody was recreated with zero live rooms during deployment. Updated the
  post-boot health checker to discover the configured service set, including the portal.

## Meeting portal update verified on 2026-09-30

- Added the separate `meet-portal` service on `/` and `/_meet/` at
  `meet.1122.academy`; existing Jitsi services were not recreated.
- Provisioned `abdeljalil@1122.academy` as the meeting administrator using a hidden
  password prompt. Only its scrypt hash and session key are persisted in the private
  `meet-admin-data` volume. This account does not grant Admin Space or Gateway roles.
- Live Chromium checks passed: admin sign-in, room creation and joining as moderator,
  logout, a non-moderator campus-style token starting a fresh room, and tokenless denial.
- Existing two-browser Jitsi diagnostic passed moderator/participant roles and
  synthetic audio/video exchange over JVB UDP 10000. This was on-host testing;
  selected candidates used the Docker network. It does not replace remote-network
  or human Gateway login verification.
- Portal authentication regression and three production configuration tests passed.
  All 16 production services were healthy after deployment.
- Portal is an additive working-tree deployment on the recorded base revision.
  Its image and source hashes are recorded separately in `deployed-images.json`;
  the private release image lock also includes the portal. The base revision alone
  does not contain this addition.

## Original verification on 2026-09-28

- Actual target: 192.0.2.25, hostname srv2006429, Ubuntu 26.04.1 LTS,
  16 GiB RAM, 193 GiB disk. No pre-existing Docker/web workload was found.
- Campus, meet and operator-selected admin-campus DNS resolve to this host.
- Valid Let's Encrypt HTTPS: campus expiry 2026-12-27 11:03:29 UTC;
  admin-campus expiry 2026-12-27 11:03:25 UTC; meet expiry 2026-12-27 11:03:34 UTC.
- All 15 production services are running and healthy. Source-built play/back/uploader/map-storage,
  admin and OAuth images are used. Third-party services and build bases are digest-pinned.
- Admin login loads in Chromium. Named SUPER_ADMIN is active, bcrypt,
  must_change_password=1. Browser login was forced to /change-password;
  the operator's required password rotation remains pending.
- The former campus JSON was found to contain empty/invalid tile layers during
  browser acceptance. Production now serves the complete bundled 31×51 office
  layout, with 1122 metadata, valid layers, private Jitsi zones and preserved credits.
  Map JSON, preview and all nine tile images load over trusted HTTPS.
- Two isolated browser diagnostics rendered the map and saw each other through
  production play/back websockets. Movement was observed in persistent live state:
  (400,1360)→(607,1360) and (368,1456)→(408,1456). Diagnostic identities had no tags.
  Their HTTP/WS requests used an internal test harness; this is not two independent
  real Gateway logins. Diagnostic analytics rows were removed after testing.
- HTTP redirects to HTTPS. Unauthorized analytics API returns 401; local admin paths
  redirect to login. Campus presents a branded login page and routes to the verified
  Gateway login UI at intra.1122.academy.
- PostgreSQL created 16 analytics tables and 14 tag definitions. A synthetic attendance
  row survived container restart and isolated restore. A failed required migration
  stopped an isolated application process with exit code 1.
- Two local Chromium sessions using diagnostic JWTs joined the same Jitsi room:
  host role moderator, learner role participant. Synthetic audio/video was exchanged
  over JVB UDP 10000 (positive received-byte counters in both browsers); a tokenless guest did not join.
  A subsequent test from two Chromium contexts on the separate Gateway host passed:
  both selected 192.0.2.25:10000/udp and received positive media bytes (912243 and
  1250426). Moderator/learner roles and tokenless denial passed remotely too.
  Synthetic media sources were used; this does not verify human camera/microphone hardware.
- Internal runtime tests verified Gateway-bound campus token issuance, missing-header
  denial and /me identity refresh. This does not substitute for real Gateway PKCE login.
- Admin tests: 26 passed. OAuth tests: 14 passed. Gateway identity tests: 3 passed.
  Back-end Jitsi JWT tests: 5 passed. Production routing/map/Jitsi invariants: 3 passed.
  Source images built successfully.
- Full encrypted backup restored into disposable containers with no published ports
  and no network. SQLite integrity, saved OAuth credential decryption, PostgreSQL,
  Redis, attendance/map probes and Jitsi/ACME state checks passed. Diagnostic data was
  removed from the live database/map volume after the successful restore.
- Independent secrets are private on disk; backups are age-encrypted. Runtime state,
  populated environments and ACME material are excluded from Git and Docker build contexts.

- Gateway deployment verified at api.1122.academy using its deployed router and OIDC
  discovery: issuer https://api.1122.academy, authorize/token/userinfo under /v1/oauth.
  Registered separate production browser PKCE and service clients through the Gateway's
  OAuthClientService. Sync client has only cursus.read.any scope/direct permission,
  no roles: token issuance and campus integration endpoint HTTP 200, broader cursus
  endpoint HTTP 403. One cursus session synced successfully into Admin Space.
- Fixed Gateway's broken API /login redirect with a narrowly scoped Traefik redirect
  to the deployed intra login UI. Existing routes were preserved. Gateway's existing
  database prepared-statement limit was exhausted; restarting only its API container
  restored token issuance. Investigate statement-cache sizing in Gateway maintenance.

## Outstanding release gates

- Operator completed named Gateway login/consent/callback: campus_users records active
  subject 1 with the requested email. Only gateway:1 has the admin tag. A missing
  cursus claim exposed a map-resolution rejection; production now explicitly permits
  the default map for authenticated users without a cursus assignment. Runtime map
  resolution redirects to the correct HTTPS campus URL. Operator browser confirmation and an actual server-issued moderator JWT from
  the named person's session remain to be verified.
- Two authenticated campus websocket sessions, disabled-user end-to-end denial,
  and real microphone/camera hardware testing remain pending.
- Hostinger firewall confirmation and representative concurrent load testing.
- The final map release has an encrypted cold backup and a complete encrypted image
  archive. The final backup passed isolated restoration with its own image pins. Both
  archives are copied off-host with matching SHA-256 checksums.
- Isolated rollback rehearsal passed for prior release f128126: archived Admin
  Space/back/map-storage/play started with restored PostgreSQL/Redis, with the
  attendance probe preserved. Live traffic was not switched to that older release.
- Requested host reboot is scheduled for approximately 2026-09-28 13:20:51 UTC.
  Post-reboot verification has not yet been reviewed. A post-boot health service is installed and enabled;
  its durable report includes the boot ID, health states, trusted URLs and DB tables. This VPS had no prior production release to roll back to.
- Encrypted backups were copied to /root/1122-campus-backups on 192.0.2.25 with
  checksum verification for the prior release. The latest backup includes Gateway
  settings and the moderator assignment, and passed isolated restore using its
  archived image pins. Off-host key recovery was verified: the age identity is encrypted to the Gateway
  host SSH key; that key successfully unwrapped it and decrypted the latest backup.
  An additional operator-controlled recovery copy is still recommended.

Scope is four-person proximity groups plus separate Jitsi rooms; no LiveKit or
Coturn. No production concurrency limit or universal network connectivity is claimed.

## 1122 meet UI deployment — 2026-10-01

The meeting portal now serves the redesigned login, meeting administration, invitations, and check-in email controls. Only `meet-portal` was rebuilt and recreated; credentials and meeting/attendance data remain in `meet-admin-data`. A private SQLite snapshot and credentials backup were taken in that volume before the additive migration. The deployed image is pinned in `deployed-images.json` and the portal-only `meet-ui-release.json` override. Live login and authenticated meeting admin pages were verified at desktop (1280px) and mobile (390px) widths, including loaded logo/CSS and no horizontal overflow. Three portal regression tests passed.

Recreate this deployed UI with the current image lock (the base revision image predates the UI):

```sh
docker compose --env-file contrib/docker/.env.production \
  -f contrib/docker/docker-compose.prod.yaml \
  -f contrib/docker/production/deployed-images.json \
  up -d --no-build --no-deps meet-portal
```

Campus frontend and meeting-server branding changes in the workspace are not part of this portal-only deployment.

## Presentation mode and Q&A — 2026-10-01

Rebuilt and deployed `meet-portal` and `prosody` with the additive presentation/Q&A changes after confirming there were no active conference rooms. Private credentials and SQLite data were backed up before migration. Both runtime images are pinned in `deployed-images.json` and `meet-presentation-release.json`. Existing meeting permissions default to discussion mode. Portal tests cover guest approval, denied/closed messaging, settings ownership and persistence; Prosody tests cover the administrator audio whitelist, notifications to Jicofo, blocked native audio overrides/public/private chat, and ordinary room isolation. The live two-browser regression confirms moderator audio, participant mute enforcement, opening/closing Q&A, reconnect restrictions, and restoring discussion mode.

The earlier portal-only UI deployment is superseded by this release. Use the current image lock for recreations:

```sh
docker compose --env-file contrib/docker/.env.production \
  -f contrib/docker/docker-compose.prod.yaml \
  -f contrib/docker/production/deployed-images.json \
  up -d --no-build --no-deps meet-portal prosody
```

## Meeting co-admins — 2026-10-01

The meeting creator can promote/remove approved participants and create/revoke single-use co-admin links. Co-admins are scoped to the meeting, can speak during presentations and manage admission/Q&A/attendance, and cannot create platform meetings or assign/end other meetings. Unused links expire with the meeting; tokens are hashed and redemption is atomic. Role changes synchronize native MUC affiliation/audio permissions and refresh the participant’s view. Native role-grant and co-admin end-conference commands are blocked.

Deployed `meet-portal` and `prosody` after confirming zero active rooms and taking a private credentials/SQLite backup. The current image IDs are recorded in `deployed-images.json` and `meet-coadmins-release.json`; both services are healthy. Five portal regression tests and Prosody role/presentation tests pass. The live multi-browser check confirmed participant promotion and microphone access, single-use invitation acceptance, co-admin approval/Q&A control, reconnect persistence, removal restoring mute restrictions, invitation revocation, and denied platform meeting creation. Previous UI/presentation override files now point at this release to avoid reverting these features.


## Meeting schedules, pagination and removal — 2026-10-01

Deployed the portal-only scheduling update after taking a private credentials and SQLite snapshot. An additive start-time migration preserves existing meeting invitations and end times. Guest admission and existing sessions follow the configured UTC start/end window; the creator can enter outside the window until manual expiry/deletion. Meeting co-admins can join before the start and retain the existing scheduled-end limit. Manual expiry closes access for everyone and keeps reports. Confirmed deletion removes associated invitations, attendance, requests and messages, and invalidates existing sessions.

All/Open/Scheduled/Archived meeting lists paginate at 10 records; attendance report lists paginate independently at 25. Six portal regression tests and three configuration checks passed. A live browser check verified that the creator joins a future conference, early guest requests are rejected, the admin form fits a 390px screen, lists paginate, expiry closes the room, and archived removal invalidates the link. All diagnostic meetings were removed. Portal and Prosody are healthy. Current image pins are recorded in `deployed-images.json` and `meet-schedule-release.json`; earlier override files point to the current portal to avoid reverting it.
