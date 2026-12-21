# 1122 Virtual Campus

A walkable online campus where moving closer to someone starts a conversation.

<p align="center">
  <img src="docs/portfolio/campus.webp" width="552" alt="A blue and white school with trees, students and an orange flag.">
</p>

Walk across the campus map and approach another avatar to start a conversation. A dedicated meeting room makes the transition from a quick question to a longer session.

This campus builds on WorkAdventure. The 1122 additions include [campus tags](#1122-virtual-campus-tags-management) and a [local Jitsi service](#local-jitsi-service). The upstream guide and credits follow.

`WorkAdventure` · `TypeScript` · `Jitsi` · `Redis`

[Watch the demo · 0:21](video/1122-campus-reel.mp4) · [Development setup](#setting-up-a-development-environment)

![](https://github.com/thecodingmachine/workadventure/workflows/Continuous%20Integration/badge.svg) [![Discord](https://img.shields.io/discord/821338762134290432?label=Discord)](https://discord.gg/G6Xh9ZM9aR) ![Awesome](https://awesome.re/badge.svg)

![WorkAdventure office image](README-MAP.png)

## WorkAdventure


WorkAdventure is a platform that allows you to design **fully customizable collaborative virtual worlds** (metaverse). 
With your own avatar, you can **interact spontaneously** with your colleagues, clients, partners (using a **video-chat system**, triggered when you approach someone).
Imagine **all types of immersive experiences** (recruitments, onboarding, trainings, digital workplace, internal/external events) on desktop, mobile or tablet.

_The little plus? The platform is **GDPR** and **open source**!_

**See more features for your [virtual office](https://workadventu.re/virtual-offices/virtual-meetings/?utm_source=github)!**

**Pricing for our [SaaS version](https://workadventu.re/pricing/?utm_source=github)!**


[![Workadventure live demo example](https://workadventu.re/wp-content/uploads/2024/02/Button-Live-Demo.png)](https://play.staging.workadventu.re/@/tcm/workadventure/wa-village/?utm_source=github)
[![Workadventure Website](https://workadventu.re/wp-content/uploads/2024/02/Button-Website.png)](https://workadventu.re/?utm_source=github)


###### Support our team!
[![Discord Logo](https://workadventu.re/wp-content/uploads/2024/02/Icon-Discord.png)](https://discord.com/invite/G6Xh9ZM9aR)
[![X Social Logo](https://workadventu.re/wp-content/uploads/2024/02/Icon-X.png)](https://twitter.com/Workadventure_)
[![LinkedIn Logo](https://workadventu.re/wp-content/uploads/2024/02/Icon-LinkedIn.png)](https://www.linkedin.com/company/workadventu-re/)


![Stats repo](https://github-readme-stats.vercel.app/api?username={username}&theme=transparent)



## Community resources

1. Want to build your own map, check out our **[map building documentation](https://docs.workadventu.re/map-building/)**
2. Check out resources developed by the WorkAdventure community at **[awesome-workadventure](https://github.com/workadventure/awesome-workadventure)**

## Setting up a production environment

We support 2 ways to set up a production environment:

- using Docker Compose
- or using a Helm chart for Kubernetes

Please check the [Setting up a production environment](docs/others/self-hosting/install.md) guide for more information.

> [!NOTE]
> WorkAdventure also provides a [hosted version](https://workadventu.re/?utm_source=github) of the application. Using the hosted version is
> the easiest way to get started and helps us to keep the project alive.

## Setting up a development environment

> [!NOTE]
> These installation instructions are for local development only. They will not work on
> remote servers as local environments do not have HTTPS certificates.

Install Docker and clone this repository.

> [!WARNING]
> If you are using Windows, make sure the End-Of-Line character is not modified by the cloning process by setting
> the `core.autocrlf` setting to false: `git config --global core.autocrlf false`

Run:

```
cp .env.template .env
docker-compose up
```

For the 1122 HTTPS local domains, create trusted local certificates before starting the stack:

```console
bash scripts/setup-local-certs.sh
```

The script installs `mkcert` when it is missing. On Debian/Ubuntu, it first installs `libnss3-tools` through apt and then falls back to the official `mkcert` binary when the `mkcert` apt package is not available in the configured repositories.

The environment will start with the OIDC mock server enabled by default.

You should now be able to browse to http://play.workadventure.localhost/ and see the application.
You can view the Traefik dashboard at http://traefik.workadventure.localhost

(Test user is "User1" and password is "pwd")

## Local Jitsi service

The 1122 development stack includes a self-hosted Jitsi Meet service at:

```text
https://meet.1122.localhost
```

Traffic is terminated by the same Traefik HTTPS proxy used by the campus. Jitsi web is only exposed through Traefik, Prosody and Jicofo are internal-only, and JVB publishes UDP `10000` for media.

Start the complete local stack with:

```console
bash scripts/dev-up.sh
```

The startup script initializes `contrib/docker/.env.dev`, generates missing Jitsi secrets, ensures the Traefik certificate exists, validates Compose, starts the services, and runs:

```console
bash scripts/jitsi-smoke-test.sh
```

Useful commands:

```console
bash scripts/jitsi-status.sh
bash scripts/jitsi-smoke-test.sh
bash scripts/jitsi-reset.sh --confirm
```

`jitsi-reset.sh --confirm` resets only Jitsi containers and Jitsi configuration volumes. It preserves the campus database, maps, OAuth runtime, analytics, and admin data.

Private JWT mode is the default for local 1122 development:

```dotenv
JITSI_URL=meet.1122.localhost
JITSI_PUBLIC_URL=https://meet.1122.localhost
JITSI_PRIVATE_MODE=true
JITSI_ENABLE_AUTH=1
JITSI_AUTH_TYPE=jwt
JITSI_ENABLE_GUESTS=0
JITSI_ISS=1122-virtual-campus
JWT_ACCEPTED_AUDIENCES=jitsi
```

`SECRET_JITSI_KEY`, `JICOFO_AUTH_PASSWORD`, and `JVB_AUTH_PASSWORD` are generated locally and must not be committed. Back signs WorkAdventure-generated Jitsi JWTs with `SECRET_JITSI_KEY`; Prosody validates the same issuer, audience, and secret.

The local campus map includes a test meeting area named `Local Jitsi Test Room` with `jitsiRoom=1122-local-jitsi-test`. It intentionally does not define `jitsiUrl`, so it validates the global `JITSI_URL`. Users with the `admin` tag or the area-specific `staff` tag receive moderator claims.

Trusted local TLS is generated by:

```console
bash scripts/setup-local-certs.sh
```

The certificate is written directly to `contrib/docker/certs/dev-cert.pem` and `contrib/docker/certs/dev-key.pem`, which Traefik already mounts. It covers `1122.localhost`, `*.1122.localhost`, `localhost`, `127.0.0.1`, and `::1`. A self-signed fallback is available only when `ALLOW_UNTRUSTED_DEV_CERT=true`; browser camera and microphone permissions can fail with an untrusted certificate.

For same-host testing, the default media advertisement works:

```dotenv
JVB_ADVERTISE_IPS=127.0.0.1
JVB_PORT=10000
JVB_DISABLE_STUN=1
JVB_STUN_SERVERS=
```

When testing from another device on the LAN, set:

```dotenv
JVB_ADVERTISE_IPS=<host LAN IP>
```

Make sure UDP `10000` is not blocked by a local firewall. To confirm meetings use the local service, inspect browser requests and verify no request is sent to `meet.jit.si`.

The template documents the intended official GHCR namespace. At the time this local stack was validated, GHCR did not publish `stable-10978` for the Jitsi images, while Docker Hub did. `scripts/init-jitsi-dev-env.sh` therefore falls back from `ghcr.io/jitsi + stable-10978` to the pinned official `jitsi/*:stable-10978` images. A different administrator-provided image repo or version is preserved.

Anonymous mode is available only for debugging and must be configured consistently:

```dotenv
JITSI_PRIVATE_MODE=false
JITSI_ENABLE_AUTH=0
JITSI_AUTH_TYPE=anonymous
JITSI_ENABLE_GUESTS=1
```

To use an external Jitsi installation later, set `JITSI_URL` to the external meeting domain, set `JITSI_PUBLIC_URL` to its full HTTPS URL, and align `JITSI_ISS`, `SECRET_JITSI_KEY`, `JWT_ACCEPTED_ISSUERS`, and `JWT_ACCEPTED_AUDIENCES` with that installation. Do not include `https://` in `JITSI_URL`.

Common diagnostics:

- `not-authorized` in Jicofo or JVB logs usually means Prosody users were created with old passwords. Run `bash scripts/jitsi-reset.sh --confirm`.
- Missing or invalid JWT settings are rejected by `scripts/jitsi-smoke-test.sh`.
- JVB media failures usually mean UDP `10000` is blocked or `JVB_ADVERTISE_IPS` is wrong for your client location.
- TLS warnings mean the mkcert root is not trusted by the browser profile in use.

If you want to disable the OIDC mock server (for anonymous access), you can run:

```console
$ docker-compose -f docker-compose.yaml -f docker-compose-no-oidc.yaml up
```

Note: on some OSes, you will need to add this line to your `/etc/hosts` file:

**/etc/hosts**
```
127.0.0.1 oidc.workadventure.localhost redis.workadventure.localhost play.workadventure.localhost traefik.workadventure.localhost matrix.workadventure.localhost extra.workadventure.localhost icon.workadventure.localhost map-storage.workadventure.localhost uploader.workadventure.localhost maps.workadventure.localhost api.workadventure.localhost front.workadventure.localhost
```


### Troubleshooting

See our [troubleshooting guide](docs/others/troubleshooting.md). 

## 1122 Virtual Campus tags management

When the 1122 admin-space stack is enabled, administrators can manage campus tags from:

- `/admin/tags`
- `/admin/users`
- `/admin/users/:userUuid`

The predefined `staff` tag is visual by default and updates the live map without forcing a reconnect. Other tags are stored for filtering, analytics, and attendance segmentation unless their visual badge flag is explicitly enabled.

Manual QA checklist:

1. Start the stack and open the admin space.
2. Open `/admin/tags` and confirm the predefined tag library is visible.
3. Create or edit a custom tag and verify it appears in the tag library.
4. Open `/admin/users` or a user profile and assign `staff` to an online user.
5. Confirm the user receives the blue `STAFF` badge in the live campus without refresh.
6. Remove `staff` and confirm the badge disappears immediately.
7. Assign a non-visual tag such as `mentor` and confirm it appears in admin UI chips but not as a live avatar badge.
