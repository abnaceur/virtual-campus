const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function close(server) {
  return new Promise((resolve) => server.close(resolve));
}
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

test("Virtual Campus OAuth authorization-code flow", async (t) => {
  let providerMode = "success";
  let campusStatus = "active";
  let tokenRequest;
  let userinfoAuthorization;
  const provider = http.createServer(async (req, res) => {
    if (req.url === "/internal/campus-users/user-7/status") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ status: campusStatus }));
    }
    if (req.url === "/v1/oauth/token" && req.method === "POST") {
      tokenRequest = { headers: req.headers, form: new URLSearchParams(await body(req)) };
      if (providerMode === "token-rejected") {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant", error_description: "authorization code client mismatch", access_token: "must-not-be-logged" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ access_token: "provider-access-token", token_type: "Bearer" }));
    }
    if (req.url === "/v1/oauth/userinfo" && req.method === "GET") {
      userinfoAuthorization = req.headers.authorization;
      res.writeHead(200, { "content-type": "application/json" });
      if (providerMode === "missing-email") {
        return res.end(JSON.stringify({ sub: "user-7", name: "Ada Lovelace", git_username: "ada-git" }));
      }
      if (providerMode === "fullname-only") {
        return res.end(JSON.stringify({ id: "internal-user-7", email: "ada@example.test", fullName: "Ada Lovelace" }));
      }
      if (providerMode === "missing-username") {
        return res.end(JSON.stringify({ id: "internal-user-7", email: "ada@example.test" }));
      }
      return res.end(JSON.stringify({
        sub: "user-7",
        email: "ada@example.test",
        name: "Ada Lovelace",
        preferred_username: "ada-preferred",
        git_username: "ada-git",
        photo_url: "https://images.example.test/ada.png"
      }));
    }
    res.writeHead(404).end();
  });
  const providerPort = await listen(provider);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "1122-oauth-flow-"));
  const configPath = path.join(directory, "oauth-config.json");
  const config = {
    enabled: true,
    client_id: "virtual-campus-client",
    client_secret: "virtual-campus-secret",
    authorization_url: `http://127.0.0.1:${providerPort}/v1/oauth/authorize`,
    token_url: `http://127.0.0.1:${providerPort}/v1/oauth/token`,
    user_info_url: `http://127.0.0.1:${providerPort}/v1/oauth/userinfo`,
    redirect_uri: "http://127.0.0.1/oauth/callback",
    scopes: "openid profile email",
    public_domain: "127.0.0.1",
    session_secret: "test-session-secret",
    session_domain: "",
    session_secure: false,
    login_page_title: "1122 Virtual Campus",
    login_button_label: "Login with 1122 Intranet"
  };
  const writeConfig = () => fs.writeFileSync(configPath, JSON.stringify(config));
  writeConfig();
  process.env.OAUTH_RUNTIME_CONFIG = configPath;
  process.env.NODE_ENV = "test";
  process.env.OAUTH_CLIENT_ID = "stale-environment-client";
  process.env.OAUTH_CLIENT_SECRET = "stale-environment-secret";
  process.env.OAUTH_TOKEN_AUTH_METHOD = "client_secret_post";
  delete process.env.ADMIN_INTERNAL_URL;
  delete process.env.ADMIN_INTERNAL_TOKEN;
  const app = require("../server");
  const campus = http.createServer(app);
  const campusPort = await listen(campus);
  const campusBase = `http://127.0.0.1:${campusPort}`;
  t.after(async () => {
    await close(campus);
    await close(provider);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  config.public_domain = `127.0.0.1:${campusPort}`;
  config.redirect_uri = `${campusBase}/oauth/callback`;
  writeConfig();

  async function startLogin() {
    const response = await fetch(`${campusBase}/auth/login?redirect=${encodeURIComponent("/campus")}`, { redirect: "manual" });
    assert.equal(response.status, 302);
    return new URL(response.headers.get("location"));
  }
  async function callback(authorizeUrl, code = "authorization-code") {
    const state = authorizeUrl.searchParams.get("state");
    return fetch(`${campusBase}/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, { redirect: "manual" });
  }
  async function captureErrors(operation) {
    const original = console.error;
    const messages = [];
    console.error = (...args) => messages.push(args.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join(" "));
    try { await operation(); } finally { console.error = original; }
    return messages.join("\n");
  }

  await t.test("forward-auth rechecks disabled users and fails closed for invalid status", async () => {
    providerMode = "success";
    const response = await callback(await startLogin());
    const cookie = response.headers.get("set-cookie").split(";")[0];
    process.env.ADMIN_INTERNAL_URL = `http://127.0.0.1:${providerPort}`;
    process.env.ADMIN_INTERNAL_TOKEN = "test-internal-token";
    try {
      for (const [status, expected] of [["active", 200], ["blocked", 403], ["inactive", 403], ["unknown", 503]]) {
        campusStatus = status;
        const result = await fetch(`${campusBase}/auth/verify`, { redirect: "manual", headers: { cookie } });
        assert.equal(result.status, expected);
      }
    } finally {
      delete process.env.ADMIN_INTERNAL_URL;
      delete process.env.ADMIN_INTERNAL_TOKEN;
      campusStatus = "active";
    }
  });

  await t.test("forward-auth redirects unauthenticated requests to the campus login page", async () => {
    const response = await fetch(`${campusBase}/auth/verify`, { redirect: "manual", headers: { "x-forwarded-uri": "/" } });
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location"), /\/auth\/login-page\?redirect=%2F/);
  });

  await t.test("runtime config overrides environment config and refreshes on the next request", async () => {
    const runtimeAuthorizeUrl = await startLogin();
    assert.equal(runtimeAuthorizeUrl.searchParams.get("client_id"), "virtual-campus-client");
    config.client_id = "updated-runtime-client";
    config.client_secret = "updated-runtime-secret";
    writeConfig();
    const updatedAuthorizeUrl = await startLogin();
    assert.equal(updatedAuthorizeUrl.searchParams.get("client_id"), "updated-runtime-client");
    config.client_id = "virtual-campus-client";
    config.client_secret = "virtual-campus-secret";
    writeConfig();
  });

  await t.test("login creates state-bound PKCE and strips token query parameters", async () => {
    config.authorization_url = `http://127.0.0.1:${providerPort}/v1/oauth/authorize?access_token=leak&refresh_token=leak&client_secret=leak&custom=kept`;
    writeConfig();
    const authorizeUrl = await startLogin();
    assert.equal(authorizeUrl.searchParams.has("access_token"), false);
    assert.equal(authorizeUrl.searchParams.has("refresh_token"), false);
    assert.equal(authorizeUrl.searchParams.has("client_secret"), false);
    assert.equal(authorizeUrl.searchParams.get("custom"), "kept");
    assert.equal(authorizeUrl.searchParams.get("response_type"), "code");
    assert.match(authorizeUrl.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.ok(app.locals.pkceStore.has(authorizeUrl.searchParams.get("state")));
    config.authorization_url = `http://127.0.0.1:${providerPort}/v1/oauth/authorize`;
    writeConfig();
  });

  await t.test("callback exchanges a form body, calls userinfo with Bearer, saves the OAuth username, and authorizes Play", async () => {
    providerMode = "success";
    const authorizeUrl = await startLogin();
    assert.equal(authorizeUrl.searchParams.get("client_id"), "virtual-campus-client");
    const response = await callback(authorizeUrl);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `${campusBase}/campus`);
    assert.match(tokenRequest.headers["content-type"], /^application\/x-www-form-urlencoded/);
    assert.equal(tokenRequest.form.get("grant_type"), "authorization_code");
    assert.equal(tokenRequest.form.get("client_id"), "virtual-campus-client");
    assert.equal(tokenRequest.form.get("redirect_uri"), `${campusBase}/oauth/callback`);
    assert.ok(tokenRequest.form.get("code_verifier"));
    assert.equal(userinfoAuthorization, "Bearer provider-access-token");

    const cookie = response.headers.get("set-cookie").split(";")[0];
    const verify = await fetch(`${campusBase}/auth/verify`, { redirect: "manual", headers: { cookie } });
    assert.equal(verify.status, 200);
    assert.equal(verify.headers.get("x-user-id"), "user-7");
    assert.equal(verify.headers.get("x-user-email"), "ada@example.test");
    assert.equal(verify.headers.get("x-user-name"), "ada-git");
    assert.equal(verify.headers.get("x-user-username"), "ada-git");
    assert.equal(verify.headers.get("x-user-git-username"), "ada-git");

    const currentUser = await fetch(`${campusBase}/api/current-user`, { headers: { cookie } }).then((res) => res.json());
    assert.equal(currentUser.username, "ada-git");
    assert.equal(currentUser.git_username, "ada-git");
    assert.equal(currentUser.preferred_username, "ada-preferred");
    assert.equal(currentUser.name, "Ada Lovelace");
  });

  await t.test("callback falls back to the OAuth full name when no OAuth username exists", async () => {
    providerMode = "fullname-only";
    const authorizeUrl = await startLogin();
    const response = await callback(authorizeUrl, "fullname-code");
    assert.equal(response.status, 302);

    const cookie = response.headers.get("set-cookie").split(";")[0];
    const verify = await fetch(`${campusBase}/auth/verify`, { redirect: "manual", headers: { cookie } });
    assert.equal(verify.status, 200);
    assert.equal(verify.headers.get("x-user-id"), "internal-user-7");
    assert.equal(verify.headers.get("x-user-email"), "ada@example.test");
    assert.equal(verify.headers.get("x-user-name"), "Ada_Lovelace");
    assert.equal(verify.headers.get("x-user-username"), "Ada_Lovelace");

    const currentUser = await fetch(`${campusBase}/api/current-user`, { headers: { cookie } }).then((res) => res.json());
    assert.equal(currentUser.username, "Ada_Lovelace");
    assert.equal(currentUser.preferred_username, "Ada_Lovelace");
    assert.equal(currentUser.name, "Ada Lovelace");

    providerMode = "success";
  });

  await t.test("an OAuth scope change invalidates existing login sessions", async () => {
    const authorizeUrl = await startLogin();
    const response = await callback(authorizeUrl, "scope-change-code");
    const cookie = response.headers.get("set-cookie").split(";")[0];
    config.scopes = `${config.scopes} cursus`;
    writeConfig();

    const verify = await fetch(`${campusBase}/auth/verify`, {
      redirect: "manual",
      headers: { cookie, "x-forwarded-uri": "/_/global/maps.example/old.json" }
    });
    assert.equal(verify.status, 302);
    assert.match(verify.headers.get("location"), /\/auth\/login-page\?redirect=/);

    config.scopes = config.scopes.replace(/\s+cursus$/, "");
    writeConfig();
  });

  await t.test("callback rejects PKCE state created under a changed OAuth config", async () => {
    const authorizeUrl = await startLogin();
    const previousTokenRequest = tokenRequest;
    config.client_id = "replacement-client";
    config.client_secret = "replacement-secret";
    writeConfig();
    const response = await callback(authorizeUrl);
    assert.equal(response.status, 302);
    const errorUrl = new URL(response.headers.get("location"));
    assert.equal(errorUrl.searchParams.get("error"), "OAuth configuration changed during login. Please start again.");
    assert.equal(tokenRequest, previousTokenRequest);
    config.client_id = "virtual-campus-client";
    config.client_secret = "virtual-campus-secret";
    writeConfig();
  });

  await t.test("client_secret_basic uses Basic authentication without a body secret", async () => {
    config.token_endpoint_auth_method = "client_secret_basic";
    writeConfig();
    const authorizeUrl = await startLogin();
    const response = await callback(authorizeUrl, "basic-code");
    assert.equal(response.status, 302);
    assert.equal(tokenRequest.headers.authorization, `Basic ${Buffer.from("virtual-campus-client:virtual-campus-secret").toString("base64")}`);
    assert.equal(tokenRequest.form.has("client_id"), false);
    assert.equal(tokenRequest.form.has("client_secret"), false);
  });

  await t.test("client_secret_post sends client credentials in the form body", async () => {
    config.token_endpoint_auth_method = "client_secret_post";
    writeConfig();
    const authorizeUrl = await startLogin();
    const response = await callback(authorizeUrl, "post-code");
    assert.equal(response.status, 302);
    assert.equal(tokenRequest.headers.authorization, undefined);
    assert.equal(tokenRequest.form.get("client_id"), "virtual-campus-client");
    assert.equal(tokenRequest.form.get("client_secret"), "virtual-campus-secret");
  });

  await t.test("missing and expired state fail with actionable diagnostics", async () => {
    const missing = await captureErrors(async () => {
      const response = await fetch(`${campusBase}/oauth/callback?code=code-only`, { redirect: "manual" });
      assert.equal(response.status, 302);
    });
    assert.match(missing, /callback_missing_params/);
    const authorizeUrl = await startLogin();
    app.locals.pkceStore.get(authorizeUrl.searchParams.get("state")).expires = Date.now() - 1;
    const expired = await captureErrors(async () => callback(authorizeUrl));
    assert.match(expired, /callback_expired/);
  });

  await t.test("token network failures and missing user data identify the failing stage", async () => {
    const validTokenUrl = config.token_url;
    config.token_url = "http://127.0.0.1:1/v1/oauth/token";
    writeConfig();
    const unreachable = await startLogin();
    const tokenLog = await captureErrors(async () => callback(unreachable));
    assert.match(tokenLog, /token_endpoint_network_error/);
    config.token_url = validTokenUrl;

    providerMode = "missing-email";
    writeConfig();
    const missingEmail = await startLogin();
    const userinfoLog = await captureErrors(async () => callback(missingEmail));
    assert.match(userinfoLog, /userinfo_missing_email/);

    providerMode = "missing-username";
    writeConfig();
    const missingUsername = await startLogin();
    const usernameLog = await captureErrors(async () => callback(missingUsername));
    assert.match(usernameLog, /userinfo_missing_username/);

    providerMode = "success";
  });

  await t.test("provider errors are logged without token values", async () => {
    providerMode = "token-rejected";
    const authorizeUrl = await startLogin();
    const log = await captureErrors(async () => callback(authorizeUrl));
    assert.match(log, /token_endpoint_failed/);
    assert.doesNotMatch(log, /must-not-be-logged/);
    assert.match(log, /invalid_grant/);
    assert.match(log, /authorization code client mismatch/);
    assert.match(log, /"status":400/);
    assert.match(log, /"client_id":"virtual-campus-client"/);
    assert.match(log, /"redirect_uri":/);
    assert.match(log, /"token_url":/);
    assert.match(log, /"token_endpoint_auth_method":"client_secret_post"/);
    providerMode = "success";
  });
});
