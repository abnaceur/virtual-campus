# Deployment verification record

Prepared from reviewed revision `8e40320e98322f8efbcead41239c4bb5564ec1f9` on branch
`deploy/production-1122-academy`. Deployed source revision: `bf8e2f95ec4ec2cc79749c97d1da75dea841ab23`. Runtime image pins are recorded in
[`deployed-images.json`](./deployed-images.json) and the private release lock. This is not yet an accepted production launch.

## Verified on 2026-09-28

- Actual target: 192.0.2.25, hostname srv2006429, Ubuntu 26.04.1 LTS,
  16 GiB RAM, 193 GiB disk. No pre-existing Docker/web workload was found.
- Campus, meet and operator-selected admin-campus DNS resolve to this host.
- Valid Let's Encrypt HTTPS: campus expiry 2026-12-27 11:03:29 UTC;
  admin-campus expiry 2026-12-27 11:03:25 UTC; meet expiry 2026-12-27 11:03:34 UTC.
- All 15 production services are running. Source-built play/back/uploader/map-storage,
  admin and OAuth images are used. Third-party services and build bases are digest-pinned.
- Admin login loads in Chromium. Named SUPER_ADMIN is active, bcrypt,
  must_change_password=1. Browser login was forced to /change-password;
  the operator's required password rotation remains pending.
- Canonical map JSON and all nine referenced tile images load over trusted HTTPS.
- HTTP redirects to HTTPS. Unauthorized analytics API returns 401; local admin paths
  redirect to login. Campus currently returns the branded login-unavailable page (503),
  because the real Gateway configuration is deliberately still disabled.
- PostgreSQL created 16 analytics tables and 14 tag definitions. A synthetic attendance
  row survived container restart and isolated restore. A failed required migration
  stopped an isolated application process with exit code 1.
- Two local Chromium sessions using diagnostic JWTs joined the same Jitsi room:
  host role moderator, learner role participant. Synthetic audio/video was exchanged
  over JVB UDP 10000 (positive received-byte counters in both browsers); a tokenless guest did not join.
  These tests used the Docker-side address, not a remote client/public-UDP path.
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

## Outstanding release gates

- Gateway access: root@192.0.2.25 still rejects the VPS key with `Permission denied
  (publickey)`. The public key was supplied to the operator. No Gateway hostname,
  issuer or OAuth endpoint was guessed. Client registration, actual PKCE callback,
  provider-disabled-user denial and least-privilege cursus sync remain unverified.
- Named Gateway campus identity, its narrowly assigned admin tag and the actual
  server-issued moderator JWT remain pending that Gateway login.
- Browser campus map movement, two authenticated campus websocket sessions and
  real remote microphone/camera tests against the public JVB UDP endpoint.
- Hostinger firewall confirmation and representative concurrent load testing.
- Host reboot/post-reboot verification and prior-production-release rollback have
  not been performed. This VPS had no prior production release to roll back to.
- Encrypted backups and the age recovery identity are currently on the VPS;
  operator-controlled off-host backup/key custody is still required.

Scope is four-person proximity groups plus separate Jitsi rooms; no LiveKit or
Coturn. No production concurrency limit or universal network connectivity is claimed.
