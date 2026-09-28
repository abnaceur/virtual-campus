# Deployment verification record

Prepared from reviewed revision `8e40320e98322f8efbcead41239c4bb5564ec1f9` on branch
`deploy/production-1122-academy`. Deployed source revision: `dc97c9cbb870a69905936b6ddb0e18d3942a7cff`. Runtime image pins are recorded in
[`deployed-images.json`](./deployed-images.json) and the private release lock. This is not yet an accepted production launch.

## Verified on 2026-09-28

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
