# Virtual Campus

A walkable online campus built on [WorkAdventure](https://github.com/workadventure/workadventure). Moving two avatars close together starts a conversation. Walking into a meeting room brings the group into Jitsi.

<p align="center">
  <img src="docs/portfolio/campus.webp" width="552" alt="A blue and white school with trees, students and an orange flag.">
</p>

[Watch the 21-second campus tour](docs/portfolio/campus.mp4) · [Captions](docs/portfolio/campus.vtt) · [Development guide](DEVELOPMENT.md) · [Upstream project](DEVELOPMENT.md#workadventure)

## Take a tour

1. Join the map from two separate browser profiles and move the two avatars towards each other.
2. Leave the conversation by walking away. Enter the meeting area to try the room-based call.
3. Open the administration space to review how campus tags organize access to the map.

The short film uses the campus map and character artwork. It was rendered offline without recording a live class.

## Run locally

Use Git, Docker Compose and Bash. The [development guide](DEVELOPMENT.md#setting-up-a-development-environment) covers local DNS, certificates and platform requirements. Review the local setup scripts before trusting a development certificate.

```sh
cp contrib/docker/.env.dev.template contrib/docker/.env.dev
```

Set your own local secrets in the untracked environment file and review the service URLs. Then use the included scripts to create the local certificates, start the stack and check the meeting service.

```sh
bash scripts/setup-local-certs.sh
bash scripts/dev-up.sh
bash scripts/jitsi-status.sh
bash scripts/jitsi-smoke-test.sh
```

## Where to look

| Component | Responsibility |
| --- | --- |
| [Play client](play/) | Map rendering, movement and proximity chat |
| [Backend](back/) | Room state and communication between players |
| [Map storage](map-storage/) | Map resources and updates |
| [Local services](contrib/docker/) | Campus administration, authentication and meeting infrastructure |

## Deployment and attribution

This repository contains the campus source and development templates. A hosted installation needs its own domain, identity provider, signing material, service credentials and certificates. Keep those files outside version control.

The upstream project’s acknowledgments, community resources, licensing links and detailed setup instructions are preserved in [the development guide](DEVELOPMENT.md).
