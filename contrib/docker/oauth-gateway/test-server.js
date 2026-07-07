const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const querystring = require("node:querystring");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "1122-oauth-gateway-test-"));
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
}

function request(url, options = {}) {
  return fetch(url, { redirect: "manual", ...options });
}

async function loadGateway({ runtimeConfig }) {
  const workdir = makeTempDir();
  const configPath = path.join(workdir, "oauth-config.json");
  fs.writeFileSync(configPath, JSON.stringify(runtimeConfig, null, 2));

  process.env.NODE_ENV = "development";
  process.env.PORT = "0";
  process.env.PUBLIC_URL_SCHEME = "http";
  process.env.OAUTH_RUNTIME_CONFIG = configPath;
  process.env.OAUTH_ENABLED = "true";
  process.env.SESSION_SECRET = "test-session-secret";
  process.env.SESSION_SECURE = "false";
  process.env.SESSION_DOMAIN = "";
  process.env.ADMIN_INTERNAL_URL = "";
  process.env.ADMIN_INTERNAL_TOKEN = "";

  delete require.cache[require.resolve("./server")];
  const app = require("./server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { app, server, configPath, workdir };
}

async function startProviderHarness({ tokenStatus = 200, tokenBody = { access_token: "token-123" }, userinfoStatus = 200, userinfoBody = { sub: "dev-user", email: "dev@1122.academy", name: "1122 Dev User", picture: "https://example.invalid/avatar.png" }, adminStatus = 200, adminBody = { status: "active" } } = {}) {
  const state = { tokenRequest: null, userinfoAuth: null, authUrl: null };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (url.pathname === "/v1/oauth/authorize") {
        state.authUrl = url;
        state.expectedRedirectUri = url.searchParams.get("redirect_uri");
        const callback = new URL(url.searchParams.get("redirect_uri"));
        callback.searchParams.set("code", "auth-code-1");
        callback.searchParams.set("state", String(url.searchParams.get("state") || ""));
        res.statusCode = 302;
        res.setHeader("location", callback.toString());
        res.end();
        return;
      }
      if (url.pathname === "/v1/oauth/token") {
        state.tokenRequest = { headers: req.headers, body };
        const parsed = querystring.parse(body);
        assert.equal(parsed.grant_type, "authorization_code");
        assert.equal(parsed.code, "auth-code-1");
        assert.equal(parsed.redirect_uri, state.expectedRedirectUri);
        res.statusCode = tokenStatus;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(tokenBody));
        return;
      }
      if (url.pathname === "/v1/oauth/userinfo") {
        state.userinfoAuth = req.headers.authorization || "";
        res.statusCode = userinfoStatus;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(userinfoBody));
        return;
      }
      if (url.pathname === "/internal/campus-users/upsert") {
        state.adminBody = body ? JSON.parse(body) : {};
        res.statusCode = adminStatus;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(adminBody));
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });
  });

  const port = await listen(server);
  state.server = server;
  state.baseUrl = `http://127.0.0.1:${port}`;
  return state;
}

test("authorize URL is code-only and callback establishes a session", async (t) => {
  const provider = await startProviderHarness();
  const gateway = await loadGateway({
    runtimeConfig: {
      enabled: true,
      client_id: "client-123",
      client_secret: "secret-456",
      authorization_url: `${provider.baseUrl}/v1/oauth/authorize`,
      token_url: `${provider.baseUrl}/v1/oauth/token`,
      user_info_url: `${provider.baseUrl}/v1/oauth/userinfo`,
      redirect_uri: "http://127.0.0.1:0/oauth/callback",
      scopes: "openid profile email",
      public_domain: "127.0.0.1:0",
      session_secret: "test-session-secret",
      session_domain: "",
      session_secure: false,
      login_page_title: "1122 Virtual Campus",
      login_button_label: "Login with 1122 Intranet"
    }
  });
  const gatewayPort = gateway.server.address().port;
  const redirectUri = `http://127.0.0.1:${gatewayPort}/oauth/callback`;
  fs.writeFileSync(gateway.configPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(gateway.configPath, "utf8")), redirect_uri: redirectUri, public_domain: `127.0.0.1:${gatewayPort}` }, null, 2));

  t.after(async () => {
    await close(gateway.server);
    await close(provider.server);
  });

  const loginResponse = await request(`http://127.0.0.1:${gatewayPort}/auth/login?redirect=%2F`);
  assert.equal(loginResponse.status, 302);
  const authorizeUrl = new URL(loginResponse.headers.get("location"));
  assert.equal(authorizeUrl.origin, provider.baseUrl);
  assert.equal(authorizeUrl.pathname, "/v1/oauth/authorize");
  assert.equal(authorizeUrl.searchParams.get("response_type"), "code");
  assert.equal(authorizeUrl.searchParams.get("client_id"), "client-123");
  assert.equal(authorizeUrl.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(authorizeUrl.searchParams.get("scope"), "openid profile email");
  assert.equal(authorizeUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorizeUrl.searchParams.get("state").length > 0, true);
  assert.equal(authorizeUrl.searchParams.has("session_id"), false);
  assert.equal(authorizeUrl.searchParams.has("access_token"), false);

  const authorizeResponse = await request(authorizeUrl.toString());
  const callbackResponse = await request(authorizeResponse.headers.get("location"));
  assert.equal(callbackResponse.status, 302);
  const cookie = callbackResponse.headers.get("set-cookie");
  assert.ok(cookie);
  const sessionCookie = cookie.split(";")[0];
  const currentUserResponse = await request(`http://127.0.0.1:${gatewayPort}/api/current-user`, { headers: { cookie: sessionCookie } });
  assert.equal(currentUserResponse.status, 200);
  const currentUser = await currentUserResponse.json();
  assert.equal(currentUser.id, "dev-user");
  assert.equal(currentUser.email, "dev@1122.academy");
  assert.equal(currentUser.name, "1122 Dev User");
  assert.equal(currentUser.picture, "https://example.invalid/avatar.png");
  assert.equal(provider.userinfoAuth, "Bearer token-123");
});

test("callback without code reports a clear failure", async (t) => {
  const provider = await startProviderHarness();
  const gateway = await loadGateway({
    runtimeConfig: {
      enabled: true,
      client_id: "client-123",
      client_secret: "secret-456",
      authorization_url: `${provider.baseUrl}/v1/oauth/authorize`,
      token_url: `${provider.baseUrl}/v1/oauth/token`,
      user_info_url: `${provider.baseUrl}/v1/oauth/userinfo`,
      redirect_uri: "http://127.0.0.1:0/oauth/callback",
      scopes: "openid profile email",
      public_domain: "127.0.0.1:0",
      session_secret: "test-session-secret",
      session_domain: "",
      session_secure: false
    }
  });
  const gatewayPort = gateway.server.address().port;
  t.after(async () => {
    await close(gateway.server);
    await close(provider.server);
  });

  const response = await request(`http://127.0.0.1:${gatewayPort}/oauth/callback?state=missing`);
  assert.equal(response.status, 302);
  const errorUrl = new URL(response.headers.get("location"));
  assert.match(errorUrl.searchParams.get("error"), /Missing OAuth callback parameters|callback did not include an authorization code/);
});

test("token endpoint errors are reported clearly", async (t) => {
  const provider = await startProviderHarness({ tokenStatus: 400, tokenBody: { error: "invalid_grant" } });
  const gateway = await loadGateway({
    runtimeConfig: {
      enabled: true,
      client_id: "client-123",
      client_secret: "secret-456",
      authorization_url: `${provider.baseUrl}/v1/oauth/authorize`,
      token_url: `${provider.baseUrl}/v1/oauth/token`,
      user_info_url: `${provider.baseUrl}/v1/oauth/userinfo`,
      redirect_uri: "http://127.0.0.1:0/oauth/callback",
      scopes: "openid profile email",
      public_domain: "127.0.0.1:0",
      session_secret: "test-session-secret",
      session_domain: "",
      session_secure: false
    }
  });
  const gatewayPort = gateway.server.address().port;
  const redirectUri = `http://127.0.0.1:${gatewayPort}/oauth/callback`;
  fs.writeFileSync(gateway.configPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(gateway.configPath, "utf8")), redirect_uri: redirectUri, public_domain: `127.0.0.1:${gatewayPort}` }, null, 2));
  t.after(async () => {
    await close(gateway.server);
    await close(provider.server);
  });

  const login = await request(`http://127.0.0.1:${gatewayPort}/auth/login`);
  const authorizeUrl = new URL(login.headers.get("location"));
  const authorizeResponse = await request(authorizeUrl.toString());
  const callback = await request(authorizeResponse.headers.get("location"));
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get("location"), /token%20exchange%20was%20rejected/);
});

test("userinfo without email is rejected clearly", async (t) => {
  const provider = await startProviderHarness({ userinfoBody: { sub: "dev-user", name: "1122 Dev User" } });
  const gateway = await loadGateway({
    runtimeConfig: {
      enabled: true,
      client_id: "client-123",
      client_secret: "secret-456",
      authorization_url: `${provider.baseUrl}/v1/oauth/authorize`,
      token_url: `${provider.baseUrl}/v1/oauth/token`,
      user_info_url: `${provider.baseUrl}/v1/oauth/userinfo`,
      redirect_uri: "http://127.0.0.1:0/oauth/callback",
      scopes: "openid profile email",
      public_domain: "127.0.0.1:0",
      session_secret: "test-session-secret",
      session_domain: "",
      session_secure: false
    }
  });
  const gatewayPort = gateway.server.address().port;
  const redirectUri = `http://127.0.0.1:${gatewayPort}/oauth/callback`;
  fs.writeFileSync(gateway.configPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(gateway.configPath, "utf8")), redirect_uri: redirectUri, public_domain: `127.0.0.1:${gatewayPort}` }, null, 2));
  t.after(async () => {
    await close(gateway.server);
    await close(provider.server);
  });

  const login = await request(`http://127.0.0.1:${gatewayPort}/auth/login`);
  const authorizeUrl = new URL(login.headers.get("location"));
  const authorizeResponse = await request(authorizeUrl.toString());
  const callback = await request(authorizeResponse.headers.get("location"));
  assert.equal(callback.status, 302);
  const errorUrl = new URL(callback.headers.get("location"));
  assert.match(errorUrl.searchParams.get("error"), /did not return an email address/);
});
