# Deployment verification record

Prepared from reviewed revision `8e40320e98322f8efbcead41239c4bb5564ec1f9` on branch
`deploy/production-1122-academy`. Resolve the branch HEAD and its private image lock
for the exact release. This is not yet an accepted production launch.

## Verified on 2026-09-28

- Actual target is this host: 192.0.2.25, hostname srv2006429, Ubuntu 26.04.1 LTS,
  16 GiB RAM, 193 GiB disk. No pre-existing Docker/web stack was found.
- Campus, meet and operator-selected admin-campus DNS resolve to this host.
- Valid Let's Encrypt HTTPS: campus expiry 2026-12-27 11:03:29 UTC;
  admin-campus expiry 2026-12-27 11:03:25 UTC; meet expiry 2026-12-27 11:03:34 UTC.
- Admin login page loads in Chromium. Named SUPER_ADMIN exists, active, bcrypt,
  must_change_password=1. Real browser login was forced to /change-password;
  the operator's required password rotation remains pending.
- Canonical map JSON is served over trusted HTTPS; referenced local asset files exist.
- Jitsi web/config.js and all four Jitsi services are healthy. Two local automated
  browsers using diagnostic JWTs joined one room: moderator claim true gave moderator,
  false gave participant. These are diagnostic identities, not Gateway campus users.
- Unique secrets generated with private filesystem permissions; encrypted secret
  backup decrypted and byte-compared successfully. Off-host custody remains pending.
- Unit suites and production invariants are exercised during release preparation.

## Pending acceptance

- Complete application deployment, persistent analytics, map movement/websockets,
  and browser asset checks after the source image build completes.
- Gateway host access: root@192.0.2.25 rejects this VPS's public key. No Gateway
  hostname, issuer or OAuth endpoints have been guessed. Actual client registration,
  PKCE callback, disabled-user denial and limited cursus sync remain unverified.
- Gateway-derived named campus identity/tag and its server-issued moderator JWT.
- Two remote browsers with real microphone/camera, JVB UDP traffic and learner controls.
- Full volume backup/isolated restore, compatible rollback and post-reboot verification.
- Hostinger firewall confirmation, off-host encrypted backup and recovery-key custody.

Launch scope is four-person proximity groups plus separate Jitsi rooms; no LiveKit
or Coturn. No representative concurrency load has been tested, so no production
concurrency limit or universal network connectivity is claimed.
