# 1122 Intranet OAuth and Gateway sync setup

The campus `oauth-guard` is an OAuth 2.0 authorization-code client with S256 PKCE. The browser visits the P2P authorization endpoint; `oauth-guard` exchanges the returned code and calls userinfo from inside its container. The callback is always browser-facing.

Admin Space Gateway synchronization is a separate OAuth 2.0 `client_credentials` integration. Do not reuse the learner-login OAuth client for synchronization.

## Local development: host gateway

1. Start `p2p-intra` and run `./scripts/seed-dev.sh`. The development seed prints two clients:
   - `1122 Virtual Campus Local` for learner login. Its callback is `https://play.1122.localhost/oauth/callback` and its scopes are `openid profile email cursus`.
   - `1122 Virtual Campus Cursus Sync` for Admin Space synchronization. It is a service application using `client_secret_post`, scope `cursus.read.any`, and direct permission `cursus.read.any`.
2. Start the campus with `contrib/docker/docker-compose.dev.yaml`. The `oauth-guard` service maps `host.docker.internal` to Docker's host gateway on Linux.
3. Sign in to `https://admin.1122.localhost/oauth`, select **Local host gateway**, paste the seeded client ID and secret, enable OAuth, and save.
4. Open `https://play.1122.localhost`. A successful login returns to `/oauth/callback`, creates the campus session, and lets Traefik's forward-auth middleware admit the Play request.

Saving publishes `/runtime/oauth-config.json` atomically through the shared `oauth-runtime` volume. `oauth-guard` reads the file on every request, so OAuth and session-cookie configuration changes do not require a restart or Compose recreation. A login already in progress is rejected with `OAuth configuration changed during login. Please start again.` when its client, redirect URI, authorization URL, token URL, or scopes changed.

The local preset uses:

| Setting | Value |
| --- | --- |
| Authorization URL | `http://host.docker.internal:3001/v1/oauth/authorize` |
| Token URL | `http://host.docker.internal:3001/v1/oauth/token` |
| Userinfo URL | `http://host.docker.internal:3001/v1/oauth/userinfo` |
| Redirect URI | `https://play.1122.localhost/oauth/callback` |
| Public/session domains | `play.1122.localhost` / `.1122.localhost` |

`OAUTH_PROVIDER_BASE_URL`, the three individual endpoint variables, and all UI fields remain configurable. Existing admin-managed settings take precedence over environment defaults.

The authorization URL is browser-facing even though token and userinfo are server-to-server. If the workstation browser cannot resolve `host.docker.internal`, set only the Authorization URL to `http://localhost:3001/v1/oauth/authorize`; keep token and userinfo on `host.docker.internal` for the container.

The seeded client uses `client_secret_post`. If an existing client is registered as `client_secret_basic`, select that exact token authentication method in Admin Space; the provider rejects method mismatches.

## Admin Space Gateway synchronization

Configure `https://admin.1122.localhost/gateway` with a dedicated P2P OAuth service application:

| Setting | Local separate Compose value |
| --- | --- |
| Gateway Base URL | `http://host.docker.internal:3001` |
| OAuth Token URL | `http://host.docker.internal:3001/v1/oauth/token` |
| OAuth Client ID | service client ID from `1122 Virtual Campus Cursus Sync` |
| OAuth Client Secret | service client secret from the local seed output |
| Token auth method | `client_secret_post` |
| Scopes | `cursus.read.any` |

The service client must be `application_type=service`, must allow `grant_types=["client_credentials"]`, and must have only the minimum direct permission `cursus.read.any` for this sync. The learner-login client may continue to use `openid profile email cursus`; it is not used for Admin Space synchronization.

For separate Docker Compose projects, keep Admin Space on `host.docker.internal:3001`. The `admin-space` service includes:

```yaml
extra_hosts:
  - "host.docker.internal:host-gateway"
```

Only use `http://p2p-gateway:3000` when both repositories are explicitly attached to the same external Docker network.

### Manual token and endpoint checks

Use a local shell and never commit the secret:

```console
curl -sS -X POST http://localhost:3001/v1/oauth/token \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "client_id=$VC_SYNC_CLIENT_ID" \
  --data-urlencode "client_secret=$VC_SYNC_CLIENT_SECRET" \
  --data-urlencode "scope=cursus.read.any"
```

The response must be HTTP 200 with `token_type` set to `Bearer`, `scope` set to `cursus.read.any`, and an `access_token`.

Then call the export endpoint:

```console
curl -sS \
  "http://localhost:3001/v1/integrations/virtual-campus/cursus-sessions?statuses=active,planned" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Accept: application/json"
```

The response must contain `sessions`, `total`, and `synced_at`. Each session contains only the stable integration fields: cursus/session IDs, names, slug, status, and nullable ISO date strings.

In Admin Space, **Test connection** obtains a service token, calls this endpoint, validates the response contract, and reports the number of active or planned sessions. **Sync cursus sessions** stores the validated snapshot transactionally, updates existing rows, inserts new rows, and archives cached active/planned rows that are no longer returned. Failed or malformed Gateway responses leave the existing cache unchanged.

## Shared Docker network

The P2P development Compose project gives its gateway the `p2p-gateway` alias. Attach the campus services to that external network with:

```console
P2P_OAUTH_NETWORK=p2p-intra-dev_p2p docker compose \
  -f contrib/docker/docker-compose.dev.yaml \
  -f contrib/docker/docker-compose.oauth-shared-network.yaml up -d
```

Select **Shared Docker network** in Admin Space. Its default provider base is `http://p2p-gateway:3000`; change `OAUTH_PROVIDER_BASE_URL` or `P2P_OAUTH_SERVICE_HOST` when the service name differs.

The authorization URL is followed by the browser. Therefore `p2p-gateway` must also resolve from the developer workstation if it is used as the authorization URL. If it does not, keep authorization browser-facing at `http://localhost:3001/v1/oauth/authorize` and use `http://p2p-gateway:3000` only for token and userinfo.

## Production

Use a production-only OAuth client; do not add local and production callbacks to the same client unless that mixing is intentional. The production values are:

| Setting | Value |
| --- | --- |
| Authorization URL | `verified Gateway authorization endpoint` |
| Token URL | `verified Gateway token endpoint` |
| Userinfo URL | `verified Gateway userinfo endpoint` |
| Redirect URI | `https://campus.1122.academy/oauth/callback` |
| Public/session domains | `campus.1122.academy` / `campus.1122.academy` |

Use a unique `SESSION_SECRET`, `ADMIN_SESSION_SECRET`, `ADMIN_ENCRYPTION_KEY`, and `ADMIN_INTERNAL_TOKEN`. Admin-managed session secret and cookie settings are reloaded from the runtime file; changing the session secret intentionally invalidates existing campus session cookies.

## Manual verification after an Admin save

1. Save the enabled OAuth configuration in `https://admin.1122.localhost/oauth`. When changing the Client ID, also enter the matching new client secret.
2. Confirm the shared runtime file changed without printing secrets: `docker compose -f contrib/docker/docker-compose.dev.yaml exec oauth-guard node -e 'const c=require("/runtime/oauth-config.json"); console.log({enabled:c.enabled,client_id:c.client_id,token_endpoint_auth_method:c.token_endpoint_auth_method,authorization_url:c.authorization_url,token_url:c.token_url,user_info_url:c.user_info_url,redirect_uri:c.redirect_uri,scopes:c.scopes,has_client_secret:c.has_client_secret})'`.
3. Open `https://play.1122.localhost/auth/login-page`, start login, and inspect the provider authorization request. Its `client_id` and `redirect_uri` must match the saved values.
4. Approve consent in the P2P gateway.
5. Inspect `oauth-guard` logs and the P2P token request. The token exchange must use the same `client_id` and `redirect_uri`, the saved token URL, and the selected token authentication method.
6. Confirm the browser returns through `/oauth/callback` and is redirected into Virtual Campus. Repeat immediately after another Admin save to verify that no restart or recreation is needed.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `unexpected callback error` | Read `oauth-guard` logs for the stage name. Network, non-2xx, missing claim, admin sync, and session-save failures are logged separately. |
| State mismatch or expired request | Restart login. State and its PKCE verifier live for 10 minutes in the `oauth-guard` process; restarts and another replica invalidate in-memory pending requests. |
| OAuth configuration changed during login | Start login again. The pending PKCE state was deliberately invalidated because Admin published a different OAuth client configuration. |
| `invalid redirect_uri` | The callback must exactly match one URI registered on the P2P OAuth client, including scheme, host, port, path, and trailing slash. |
| Scopes not approved | Activate `openid`, `profile`, and `email`, then approve all three on the client. |
| Token endpoint unreachable | From `oauth-guard`, use `host.docker.internal:3001` with the Linux `extra_hosts` mapping or attach both projects to the shared network and use `p2p-gateway:3000`. |
| `fetch failed` | From `admin-space`, verify `http://host.docker.internal:3001` is reachable and that the host-gateway override is loaded. |
| `invalid_client` | Check the service client ID, secret, and selected token auth method. Do not paste the learner-login client here. |
| `Client is not a service application` | Create or select an OAuth service application; browser/web clients are rejected for `client_credentials`. |
| Unknown or inactive scope | Register and approve `cursus.read.any` on the service client. |
| Insufficient permissions | Assign direct permission `cursus.read.any` to the service client, or a role that effectively contains it. |
| Endpoint `404` | Confirm P2P Gateway includes `/v1/integrations/virtual-campus/cursus-sessions` and that Admin Space Gateway Base URL points to the Gateway API root. |
| Invalid Gateway response | Inspect the Gateway endpoint response for missing fields, invalid dates/statuses, duplicate `cursus_session_id`, or `total` not matching `sessions.length`. The Admin cache is intentionally left unchanged. |
| Userinfo missing email | Verify the P2P user has `user_auth.email` and the client is approved for the `email` scope. |
| `access_token query parameters are not accepted` | Start a new authorization-code flow. Tokens belong in the `Authorization: Bearer` header only; remove stale custom login redirects. |

OAuth logs redact tokens, client secrets, PKCE verifiers, and passwords. Do not add these values to diagnostic log statements.
