const fixturePassword = require("node:crypto").randomBytes(24).toString("hex");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const bcrypt = require("bcryptjs");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "1122-admin-test-"));
process.env.ADMIN_DB_PATH = path.join(directory, "admin.sqlite");
process.env.OAUTH_RUNTIME_CONFIG = path.join(directory, "oauth-config.json");
process.env.ADMIN_ENCRYPTION_KEY = "test-encryption-key";
const { db, encrypt, decrypt, exportOAuthConfig } = require("../db");

test("database contains all required admin tables", () => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const name of ["admin_users", "campus_users", "oauth_client_config", "maps", "settings", "audit_logs"]) assert.ok(names.includes(name));
});

test("explicit bootstrap creates and rotates admin; restarts preserve credentials", () => {
  const { bootstrapAdmin } = require("../bootstrap-admin");
  assert.equal(db.prepare("SELECT COUNT(*) count FROM admin_users").get().count, 0);
  const password = require("node:crypto").randomBytes(24).toString("hex");
  bootstrapAdmin(db, password);
  const seedAdmin = require("../seeders/001-default-admin");
  const seedSettings = require("../seeders/002-default-settings");
  const seedMap = require("../seeders/003-default-map");
  process.env.MAPS_PUBLIC_URL = "https://maps.1122.localhost";
  seedAdmin(db); seedAdmin(db); seedSettings(db, encrypt); seedSettings(db, encrypt); seedMap(db); seedMap(db);
  const admin = db.prepare("SELECT * FROM admin_users WHERE email=?").get("abdeljalil@1122.academy");
  const map = db.prepare("SELECT * FROM maps WHERE slug=?").get("1122-campus");
  assert.equal(admin.role, "SUPER_ADMIN");
  assert.equal(admin.must_change_password, 1);
  assert.ok(bcrypt.compareSync(password, admin.password_hash));
  assert.equal(db.prepare("SELECT COUNT(*) count FROM admin_users").get().count, 1);
  assert.equal(db.prepare("SELECT password_hash FROM admin_users").get().password_hash, admin.password_hash);
  db.prepare("UPDATE admin_users SET role='VIEWER', status='disabled', must_change_password=0").run();
  const rotated = require("node:crypto").randomBytes(24).toString("hex");
  db.prepare("INSERT INTO admin_sessions VALUES (?, ?, ?)").run("old-session", "{}", Date.now()+60000);
  bootstrapAdmin(db, rotated);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM admin_sessions").get().count, 0);
  const updated = db.prepare("SELECT * FROM admin_users").get();
  assert.equal(updated.role, "SUPER_ADMIN");
  assert.equal(updated.status, "active");
  assert.equal(updated.must_change_password, 1);
  assert.ok(bcrypt.compareSync(rotated, updated.password_hash));
  assert.ok(!bcrypt.compareSync(password, updated.password_hash));
  assert.throws(() => bootstrapAdmin(db, "short"));
  assert.throws(() => bootstrapAdmin(db, "x".repeat(73)));

  assert.equal(db.prepare("SELECT COUNT(*) count FROM maps WHERE slug='1122-campus'").get().count, 1);
  assert.equal(map.map_url, "https://maps.1122.localhost/1122-maps/map-1122-campus.json");
  assert.equal(map.play_path, "/_/global/maps.1122.localhost/1122-maps/map-1122-campus.json");
  assert.equal(map.is_default, 1);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='START_ROOM_URL'").get().value, map.play_path);

  const customMapUrl = "https://maps.example.test/custom-campus.json";
  const customPlayPath = "/_/global/maps.example.test/custom-campus.json";
  db.prepare("UPDATE maps SET url=?, play_path=?, map_url=? WHERE id=?").run(customMapUrl, customPlayPath, customMapUrl, map.id);
  db.prepare("UPDATE settings SET value=? WHERE key='START_ROOM_URL'").run(customPlayPath);
  seedMap(db);
  const reseededMap = db.prepare("SELECT * FROM maps WHERE id=?").get(map.id);
  assert.equal(reseededMap.map_url, customMapUrl);
  assert.equal(reseededMap.play_path, customPlayPath);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='START_ROOM_URL'").get().value, customPlayPath);
});

test("secret encryption round-trips and runtime OAuth export masks nothing needed by guard", () => {
  const encrypted = encrypt("secret-value");
  assert.notEqual(encrypted, "secret-value");
  assert.equal(decrypt(encrypted), "secret-value");
  exportOAuthConfig();
  const runtime = JSON.parse(fs.readFileSync(process.env.OAUTH_RUNTIME_CONFIG, "utf8"));
  assert.equal(runtime.login_page_title, "1122 Virtual Campus");
  assert.equal(runtime.enabled, false);
  assert.equal(runtime.environment_preset, "custom");
  assert.equal(runtime.token_endpoint_auth_method, "client_secret_post");
  assert.match(runtime.scopes, /(?:^|\s)cursus(?:\s|$)/);
  assert.ok(runtime.session_secret);
  assert.equal(fs.statSync(process.env.OAUTH_RUNTIME_CONFIG).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(directory).some((name) => name.endsWith(".tmp")), false);
});

test("oauth seeder derives the redirect URI from the active domain", () => {
  process.env.PUBLIC_URL_SCHEME = "https";
  process.env.DOMAIN = "play.1122.localhost";
  process.env.OAUTH_REDIRECT_URI = "";
  const seedSettings = require("../seeders/002-default-settings");
  db.prepare("DELETE FROM oauth_client_config WHERE id = 1").run();
  seedSettings(db, encrypt);
  const oauth = db.prepare("SELECT redirect_uri, public_domain FROM oauth_client_config WHERE id=1").get();
  assert.equal(oauth.redirect_uri, "https://play.1122.localhost/oauth/callback");
  assert.equal(oauth.public_domain, "play.1122.localhost");
});

test("settings seeder fills 1122 Gateway defaults for P2P communication", () => {
  const previousSharedBaseUrl = process.env.P2P_OAUTH_SHARED_BASE_URL;
  const previousGatewayTokenUrl = process.env.GATEWAY_TOKEN_URL;
  try {
    delete process.env.P2P_OAUTH_SHARED_BASE_URL;
    process.env.GATEWAY_TOKEN_URL = "";
    const seedSettings = require("../seeders/002-default-settings");
    for (const key of ["GATEWAY_BASE_URL", "GATEWAY_TOKEN_URL", "GATEWAY_STATUS", "GATEWAY_TOKEN_AUTH_METHOD", "GATEWAY_SCOPES"]) {
      db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    }
    seedSettings(db, encrypt);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='GATEWAY_BASE_URL'").get().value, "http://host.docker.internal:3001");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='GATEWAY_TOKEN_URL'").get().value, "http://host.docker.internal:3001/v1/oauth/token");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='GATEWAY_STATUS'").get().value, "disabled");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='GATEWAY_TOKEN_AUTH_METHOD'").get().value, "client_secret_post");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='GATEWAY_SCOPES'").get().value, "cursus.read.any");
  } finally {
    if (previousSharedBaseUrl === undefined) delete process.env.P2P_OAUTH_SHARED_BASE_URL;
    else process.env.P2P_OAUTH_SHARED_BASE_URL = previousSharedBaseUrl;
    if (previousGatewayTokenUrl === undefined) delete process.env.GATEWAY_TOKEN_URL;
    else process.env.GATEWAY_TOKEN_URL = previousGatewayTokenUrl;
  }
});

test("Gateway response validation rejects malformed cursus-session snapshots", () => {
  const app = require("../server");
  const valid = {
    sessions: [{
      cursus_id: 1,
      cursus_session_id: 12,
      cursus_name: "Sahara",
      cursus_session_name: "Sahara July 2026",
      cursus_session_slug: "sahara-july-2026",
      status: "active",
      start_at: "2026-07-01T00:00:00.000Z",
      end_at: null
    }],
    total: 1,
    synced_at: "2026-07-10T08:00:00.000Z"
  };
  assert.equal(app.validateGatewayCursusSessionsResponse(valid)[0].cursus_session_id, 12);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ total: 0 }), /sessions must be an array/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ sessions: {}, total: 0 }), /sessions must be an array/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ ...valid, total: 2 }), /total must equal/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ sessions: [{ ...valid.sessions[0], cursus_id: "x" }], total: 1 }), /invalid cursus_id/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ sessions: [{ ...valid.sessions[0], status: "paused" }], total: 1 }), /invalid status/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ sessions: [{ ...valid.sessions[0], start_at: "not-a-date" }], total: 1 }), /invalid start_at/);
  assert.throws(() => app.validateGatewayCursusSessionsResponse({ sessions: [valid.sessions[0], valid.sessions[0]], total: 2 }), /duplicate cursus_session_id/);
});

test("Gateway token acquisition supports post and basic auth, caches tokens, and sanitizes failures", async () => {
  const app = require("../server");
  const previousFetch = global.fetch;
  db.prepare("DELETE FROM settings WHERE key LIKE 'GATEWAY_%'").run();
  const put = (key, value, secret = false) => db.prepare("INSERT INTO settings (key,value,type,category,is_secret) VALUES (?,?,?,?,?)").run(key, secret ? encrypt(value) : value, "string", "integrations", secret ? 1 : 0);
  put("GATEWAY_STATUS", "enabled");
  put("GATEWAY_BASE_URL", "https://gateway.example.test");
  put("GATEWAY_TOKEN_URL", "https://gateway.example.test/v1/oauth/token");
  put("GATEWAY_CLIENT_ID", "vc-sync");
  put("GATEWAY_CLIENT_SECRET", "super-secret", true);
  put("GATEWAY_TOKEN_AUTH_METHOD", "client_secret_post");
  put("GATEWAY_SCOPES", "cursus.read.any");
  let calls = 0;
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = options.body.toString();
    assert.match(body, /grant_type=client_credentials/);
    assert.match(body, /client_id=vc-sync/);
    assert.match(body, /client_secret=super-secret/);
    assert.match(body, /scope=cursus.read.any/);
    return new Response(JSON.stringify({ access_token: "token-post", token_type: "Bearer", expires_in: 900 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  app.clearGatewayTokenCache();
  assert.equal(await app.getGatewayServiceToken(), "token-post");
  assert.equal(await app.getGatewayServiceToken(), "token-post");
  assert.equal(calls, 1);

  app.clearGatewayTokenCache();
  db.prepare("UPDATE settings SET value='client_secret_basic' WHERE key='GATEWAY_TOKEN_AUTH_METHOD'").run();
  global.fetch = async (_url, options) => {
    assert.equal(options.headers.authorization, `Basic ${Buffer.from("vc-sync:super-secret").toString("base64")}`);
    assert.doesNotMatch(options.body.toString(), /client_secret/);
    return new Response(JSON.stringify({ access_token: "token-basic", expires_in: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  assert.equal(await app.getGatewayServiceToken(), "token-basic");

  app.clearGatewayTokenCache();
  global.fetch = async () => new Response(JSON.stringify({ error: "invalid_client", error_description: "bad client_secret=super-secret" }), { status: 401, headers: { "content-type": "application/json" } });
  await assert.rejects(() => app.getGatewayServiceToken(), (error) => {
    assert.match(error.message, /Invalid client credentials/);
    assert.doesNotMatch(error.message, /super-secret/);
    return true;
  });
  global.fetch = previousFetch;
});

test("Gateway synchronization upserts and archives inside a snapshot transaction", () => {
  const app = require("../server");
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  const mapId = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default)
    VALUES ('Sync Map', 'sync-map', 'https://maps.example/sync.tmj', '/~/sync/main.wam', 'remote_map_url', 'https://maps.example/sync.tmj', 'active', 0)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,cursus_session_slug,status,start_at,end_at,synced_at)
    VALUES (1,10,'Old','Old Active','old-active','active',NULL,NULL,'old'),(1,11,'Old','Existing Planned','existing-planned','planned',NULL,NULL,'old')`).run();
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 10, 'Old', 'Old Active')`).run(mapId);
  const summary = app.syncGatewayCursusSessions([
    { cursus_id: 1, cursus_session_id: 11, cursus_name: "Sahara", cursus_session_name: "Updated Planned", cursus_session_slug: "updated-planned", status: "planned", start_at: null, end_at: null },
    { cursus_id: 2, cursus_session_id: 12, cursus_name: "Atlas", cursus_session_name: "New Active", cursus_session_slug: "new-active", status: "active", start_at: null, end_at: null }
  ]);
  assert.deepEqual({ total: summary.total, created: summary.created, updated: summary.updated, archived: summary.archived, assignmentsRemoved: summary.assignmentsRemoved }, { total: 2, created: 1, updated: 1, archived: 1, assignmentsRemoved: 1 });
  assert.equal(db.prepare("SELECT status FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=10").get().status, "archived");
  assert.equal(db.prepare("SELECT status FROM campus_map_cursus_sessions WHERE gateway_cursus_session_id=10").get().status, "archived");
  assert.equal(db.prepare("SELECT cursus_session_name FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=11").get().cursus_session_name, "Updated Planned");
  assert.equal(db.prepare("SELECT status FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=12").get().status, "active");
});

test("bootstrapped admin signs in locally and must change password", async () => {
  require("../bootstrap-admin").bootstrapAdmin(db, fixturePassword);
  process.env.ADMIN_SESSION_SECURE = "false";
  process.env.ADMIN_SESSION_SECRET = "test-session-secret";
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/login`);
    const html = await login.text();
    assert.match(html, /1122 Virtual Campus Admin/);
    assert.doesNotMatch(html, /WorkAdventure/);
    const token = html.match(/name="_csrf" value="([^"]+)"/)[1];
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const response = await fetch(`${base}/login`, {
      method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: token, email: "abdeljalil@1122.academy", password: fixturePassword, next: "/" })
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/");
    const authenticatedCookie = response.headers.get("set-cookie").split(";")[0];
    const protectedResponse = await fetch(`${base}/`, { redirect: "manual", headers: { cookie: authenticatedCookie } });
    assert.equal(protectedResponse.status, 302);
    assert.equal(protectedResponse.headers.get("location"), "/change-password");
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("OAuth save preserves a blank secret and blocks a client ID change without a new secret", async () => {
  db.prepare("UPDATE admin_users SET must_change_password=0 WHERE email=?").run("abdeljalil@1122.academy");
  db.prepare("UPDATE oauth_client_config SET enabled=1, client_id=?, client_secret_encrypted=? WHERE id=1")
    .run("existing-client", encrypt("existing-secret"));
  exportOAuthConfig();
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/login`);
    const loginHtml = await login.text();
    const loginToken = loginHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const anonymousCookie = login.headers.get("set-cookie").split(";")[0];
    const authenticated = await fetch(`${base}/login`, {
      method: "POST", redirect: "manual", headers: { cookie: anonymousCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: loginToken, email: "abdeljalil@1122.academy", password: fixturePassword, next: "/" })
    });
    const cookie = authenticated.headers.get("set-cookie").split(";")[0];
    const oauthPage = await fetch(`${base}/oauth`, { headers: { cookie } });
    const oauthHtml = await oauthPage.text();
    assert.match(oauthHtml, /Stored — leave blank to keep/);
    assert.match(oauthHtml, /Changing the Client ID requires the matching new client secret/);
    const csrfToken = oauthHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const form = (clientId) => new URLSearchParams({
      _csrf: csrfToken,
      enabled: "on",
      environment_preset: "custom",
      client_id: clientId,
      client_secret: "",
      token_endpoint_auth_method: "client_secret_post",
      authorization_url: "https://provider.example.test/oauth/authorize",
      token_url: "https://provider.example.test/oauth/token",
      user_info_url: "https://provider.example.test/oauth/userinfo",
      redirect_uri: "https://play.example.test/oauth/callback",
      scopes: "openid profile email",
      public_domain: "play.example.test",
      session_domain: ".example.test",
      session_secure: "on",
      session_secret: "",
      login_page_title: "1122 Virtual Campus",
      login_button_label: "Login with 1122 Intranet"
    });
    const preserved = await fetch(`${base}/oauth`, {
      method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: form("existing-client")
    });
    assert.equal(preserved.status, 302);
    let runtime = JSON.parse(fs.readFileSync(process.env.OAUTH_RUNTIME_CONFIG, "utf8"));
    assert.equal(runtime.has_client_secret, true);
    assert.equal(runtime.client_secret, "existing-secret");

    const blocked = await fetch(`${base}/oauth`, {
      method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: form("different-client")
    });
    assert.equal(blocked.status, 302);
    assert.equal(db.prepare("SELECT client_id FROM oauth_client_config WHERE id=1").get().client_id, "existing-client");
    runtime = JSON.parse(fs.readFileSync(process.env.OAUTH_RUNTIME_CONFIG, "utf8"));
    assert.equal(runtime.client_id, "existing-client");
    assert.equal(runtime.client_secret, "existing-secret");
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("analytics settings page saves persisted values and shows export block", async () => {
  db.prepare("UPDATE admin_users SET must_change_password=0 WHERE email=?").run("abdeljalil@1122.academy");
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/login`);
    const loginHtml = await login.text();
    const loginToken = loginHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const anonymousCookie = login.headers.get("set-cookie").split(";")[0];
    const authenticated = await fetch(`${base}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: anonymousCookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: loginToken, email: "abdeljalil@1122.academy", password: fixturePassword, next: "/" })
    });
    const cookie = authenticated.headers.get("set-cookie").split(";")[0];

    const settingsPage = await fetch(`${base}/admin/settings`, { headers: { cookie } });
    const settingsHtml = await settingsPage.text();
    assert.match(settingsHtml, /Analytics and badge configuration/);
    assert.match(settingsHtml, /Environment export/);
    const csrfToken = settingsHtml.match(/name="_csrf" value="([^"]+)"/)[1];

    const saved = await fetch(`${base}/admin/settings`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        _csrf: csrfToken,
        VC_ANALYTICS_ENABLED: "true",
        VC_ANALYTICS_DB_URL: "postgres://analytics:test@db:5432/virtual_campus",
        VC_ANALYTICS_RETENTION_DAYS: "365",
        VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS: "15",
        VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD: "200",
        VC_ANALYTICS_CAPTURE_INTERACTIONS: "true",
        VC_STAFF_BADGE_ENABLED: "true",
        VC_STAFF_BADGE_LABEL: "faculty",
        VC_STAFF_BADGE_BACKGROUND: "#0044AA",
        VC_STAFF_BADGE_TEXT: "#FFFFFF",
        VC_REPORT_TIMEZONE: "UTC"
      })
    });
    assert.equal(saved.status, 302);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='VC_STAFF_BADGE_LABEL'").get().value, "faculty");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS'").get().value, "15");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='VC_ANALYTICS_CAPTURE_MOVEMENT'").get().value, "false");

    const updatedPage = await fetch(`${base}/admin/settings`, { headers: { cookie } });
    const updatedHtml = await updatedPage.text();
    assert.match(updatedHtml, /faculty/);
    assert.match(updatedHtml, /VC_ANALYTICS_DB_URL=postgres:\/\/analytics:test@db:5432\/virtual_campus/);
    assert.match(updatedHtml, /Restart play after applying the environment export/);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map resolver redirects users to their assigned cursus-session map", async () => {
  process.env.ADMIN_API_TOKEN = "admin-api-test-token";
  process.env.PLAY_PUBLIC_URL = "https://play.1122.localhost";
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  const defaultMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default)
    VALUES ('Default', 'default', 'https://maps.example/default.tmj', '/_/global/maps.example/default.tmj', 'remote_map_url', 'https://maps.example/default.tmj', 'active', 1)`).run().lastInsertRowid;
  const sessionMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default)
    VALUES ('Sahara', 'sahara', 'https://maps.example/sahara.tmj', '/~/sahara-july-2026/main.wam', 'remote_map_url', 'https://maps.example/sahara.tmj', 'active', 0)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,status)
    VALUES (1, 12, 'Sahara', 'Sahara July 2026', 'active')`).run();
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 12, 'Sahara', 'Sahara July 2026')`).run(sessionMap);
  assert.ok(defaultMap);
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const root = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}&primary_cursus_session_id=12`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    assert.equal(root.status, 200);
    assert.equal(root.headers.get("cache-control"), "no-store");
    assert.deepEqual(await root.json(), { redirectUrl: "https://play.1122.localhost/~/sahara-july-2026/main.wam" });

    const map = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/~/sahara-july-2026/main.wam")}&primary_cursus_session_id=12`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    const payload = await map.json();
    assert.equal(payload.mapUrl, "https://maps.example/sahara.tmj");
    assert.equal(payload.group, "cursus-session-12");
    assert.equal(payload.metadata.cursus_session_id, 12);

    const fallback = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    assert.deepEqual(await fallback.json(), { redirectUrl: "https://play.1122.localhost/_/global/maps.example/default.tmj" });

    const missingClaim = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}`, {
      headers: {
        authorization: "Bearer admin-api-test-token",
        "x-user-id": "student-without-cursus",
        "x-user-authenticated": "true"
      }
    });
    assert.equal(missingClaim.status, 409);
    assert.equal((await missingClaim.json()).code, "CURSUS_SESSION_REQUIRED");
    process.env.ALLOW_DEFAULT_MAP_WITHOUT_CURSUS = "true";
    try {
      const allowedDefault = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}`, {
        headers: { authorization: "Bearer admin-api-test-token", "x-user-id": "1", "x-user-authenticated": "true" }
      });
      assert.equal(allowedDefault.status, 200);
      assert.deepEqual(await allowedDefault.json(), { redirectUrl: "https://play.1122.localhost/_/global/maps.example/default.tmj" });
    } finally { delete process.env.ALLOW_DEFAULT_MAP_WITHOUT_CURSUS; }
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map resolver returns schema-compatible payload for remote default map urls", async () => {
  process.env.ADMIN_API_TOKEN = "admin-api-test-token";
  process.env.PLAY_PUBLIC_URL = "https://play.1122.localhost";
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, wam_url, status, is_default, authentication_mandatory)
    VALUES ('1122 main campus', '1122-main-campus', 'https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json', '/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json', 'remote_map_url', 'https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json', NULL, 'active', 1, 1)`).run();
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json")}`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    const payload = await response.json();
    assert.equal(payload.mapUrl, "https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json");
    assert.equal(payload.group, null);
    assert.equal(payload.authenticationMandatory, true);
    assert.equal(Object.hasOwn(payload, "wamUrl"), false);
    assert.equal(Object.hasOwn(payload, "mode"), false);
    assert.equal(Object.hasOwn(payload, "fallbackUsed"), false);
    assert.equal(Object.hasOwn(payload, "reason"), false);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map resolver canonicalizes stale global play paths from remote map url", async () => {
  process.env.ADMIN_API_TOKEN = "admin-api-test-token";
  process.env.PLAY_PUBLIC_URL = "https://play.1122.localhost";
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,status)
    VALUES (1, 1, 'Sahara2026', 'Sahara 2026 - 1', 'active')`).run();
  const mapId = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, wam_url, status, is_default, authentication_mandatory)
    VALUES ('1122 main campus', '1122-main-campus', 'https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json', '/_/global/maps.1122.localhost/1122-maps/my-map/map-old.json', 'remote_map_url', 'https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json', NULL, 'active', 0, 1)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 1, 'Sahara2026', 'Sahara 2026 - 1')`).run(mapId);
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const root = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}&primary_cursus_session_id=1`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    assert.deepEqual(await root.json(), {
      redirectUrl: "https://play.1122.localhost/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json"
    });

    const stalePath = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/_/global/maps.1122.localhost/1122-maps/my-map/map-old.json")}&primary_cursus_session_id=1`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    assert.deepEqual(await stalePath.json(), {
      redirectUrl: "https://play.1122.localhost/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json"
    });

    const selected = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/_/global/maps.1122.localhost/1122-maps/my-map/map-1122-campus.json")}&primary_cursus_session_id=1`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    const payload = await selected.json();
    assert.equal(payload.mapUrl, "https://maps.1122.localhost/1122-maps/my-map/map-1122-campus.json");
    assert.equal(payload.metadata.cursus_session_id, 1);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map resolver shows selector for several assigned maps and validates selected map", async () => {
  process.env.ADMIN_API_TOKEN = "admin-api-test-token";
  process.env.PLAY_PUBLIC_URL = "https://play.1122.localhost";
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,status)
    VALUES (1,22,'Core','Core July','active')`).run();
  const firstMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default, priority)
    VALUES ('Alpha', 'alpha', 'https://maps.example/alpha.tmj', '/~/alpha/main.wam', 'remote_map_url', 'https://maps.example/alpha.tmj', 'active', 0, 20)`).run().lastInsertRowid;
  const secondMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default, priority)
    VALUES ('Beta', 'beta', 'https://maps.example/beta.tmj', '/~/beta/main.wam', 'remote_map_url', 'https://maps.example/beta.tmj', 'active', 0, 10)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 22, 'Core', 'Core July'), (?, 1, 22, 'Core', 'Core July')`).run(firstMap, secondMap);
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const root = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/")}&primary_cursus_session_id=22`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    const selector = await root.json();
    assert.equal(selector.mode, "selection");
    assert.deepEqual(selector.maps.map((map) => map.name), ["Beta", "Alpha"]);

    const selectedPath = await fetch(`${base}/api/map?playUri=${encodeURIComponent("https://play.1122.localhost/~/beta/main.wam")}&primary_cursus_session_id=22`, {
      headers: { authorization: "Bearer admin-api-test-token" }
    });
    const payload = await selectedPath.json();
    assert.equal(payload.mapUrl, "https://maps.example/beta.tmj");
    assert.equal(payload.metadata.cursus_session_id, 22);

    const selection = await fetch(`${base}/api/campus/map-selection`, {
      method: "POST",
      headers: { authorization: "Bearer admin-api-test-token", "content-type": "application/json", "x-user-cursus-session-id": "22" },
      body: JSON.stringify({ mapId: String(secondMap) })
    });
    assert.deepEqual(await selection.json(), {
      redirectUrl: "https://play.1122.localhost/~/beta/main.wam",
      map: { id: String(secondMap), name: "Beta", description: "", slug: "beta", isDefault: false, previewImageUrl: "" }
    });

    const forbidden = await fetch(`${base}/api/campus/map-selection`, {
      method: "POST",
      headers: { authorization: "Bearer admin-api-test-token", "content-type": "application/json", "x-user-cursus-session-id": "22" },
      body: JSON.stringify({ mapId: "https://evil.example/map.tmj" })
    });
    assert.equal(forbidden.status, 400);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map resolver revalidates refreshed room paths after assignment changes", async () => {
  process.env.ADMIN_API_TOKEN = "admin-api-test-token";
  process.env.PLAY_PUBLIC_URL = "https://play.1122.localhost";
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,status)
    VALUES (1,44,'Core','Core Refresh','active')`).run();
  const oldMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default, priority)
    VALUES ('Old Map', 'old-map', 'https://maps.example/old.tmj', '/~/old/main.wam', 'remote_map_url', 'https://maps.example/old.tmj', 'active', 0, 10)`).run().lastInsertRowid;
  const newMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default, priority)
    VALUES ('New Map', 'new-map', 'https://maps.example/new.tmj', '/~/new/main.wam', 'remote_map_url', 'https://maps.example/new.tmj', 'active', 0, 10)`).run().lastInsertRowid;
  const extraMap = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default, priority)
    VALUES ('Extra Map', 'extra-map', 'https://maps.example/extra.tmj', '/~/extra/main.wam', 'remote_map_url', 'https://maps.example/extra.tmj', 'active', 0, 20)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 44, 'Core', 'Core Refresh')`).run(oldMap);
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const requestMap = (playUri) => fetch(`${base}/api/map?playUri=${encodeURIComponent(playUri)}&primary_cursus_session_id=44`, {
    headers: { authorization: "Bearer admin-api-test-token" }
  }).then((response) => response.json());
  try {
    assert.equal((await requestMap("https://play.1122.localhost/~/old/main.wam")).mapUrl, "https://maps.example/old.tmj");

    db.prepare("UPDATE campus_map_cursus_sessions SET status='archived', deleted_at=CURRENT_TIMESTAMP WHERE campus_map_id=?").run(oldMap);
    db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
      VALUES (?, 1, 44, 'Core', 'Core Refresh')`).run(newMap);
    assert.deepEqual(await requestMap("https://play.1122.localhost/~/old/main.wam"), {
      redirectUrl: "https://play.1122.localhost/~/new/main.wam"
    });

    db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
      VALUES (?, 1, 44, 'Core', 'Core Refresh')`).run(extraMap);
    assert.deepEqual(await requestMap("https://play.1122.localhost/~/old/main.wam"), {
      redirectUrl: "https://play.1122.localhost/"
    });
    const selector = await requestMap("https://play.1122.localhost/");
    assert.equal(selector.mode, "selection");
    assert.deepEqual(selector.maps.map((map) => map.name), ["New Map", "Extra Map"]);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("map deletion archives assignments and protects the only default map", () => {
  const app = require("../server");
  db.prepare("DELETE FROM campus_map_cursus_sessions").run();
  db.prepare("DELETE FROM gateway_cursus_session_cache").run();
  db.prepare("DELETE FROM maps").run();
  const onlyDefault = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default)
    VALUES ('Only Default', 'only-default', 'https://maps.example/default.tmj', '/_/global/maps.example/default.tmj', 'remote_map_url', 'https://maps.example/default.tmj', 'active', 1)`).run().lastInsertRowid;
  assert.equal(app.deleteMap(onlyDefault).error, "DEFAULT_MAP_REQUIRED");
  const replacement = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, status, is_default)
    VALUES ('Replacement', 'replacement', 'https://maps.example/replacement.tmj', '/_/global/maps.example/replacement.tmj', 'remote_map_url', 'https://maps.example/replacement.tmj', 'active', 0)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,status)
    VALUES (1,33,'Core','Core Delete','active')`).run();
  db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id, gateway_cursus_id, gateway_cursus_session_id, gateway_cursus_name, gateway_cursus_session_name)
    VALUES (?, 1, 33, 'Core', 'Core Delete')`).run(onlyDefault);
  const result = app.deleteMap(onlyDefault);
  assert.equal(result.deleted, true);
  assert.equal(result.assignmentsRemoved, 1);
  assert.equal(db.prepare("SELECT deleted_at IS NOT NULL deleted FROM maps WHERE id=?").get(onlyDefault).deleted, 1);
  assert.equal(db.prepare("SELECT status FROM campus_map_cursus_sessions WHERE campus_map_id=?").get(onlyDefault).status, "archived");
  assert.equal(db.prepare("SELECT is_default FROM maps WHERE id=?").get(replacement).is_default, 1);
});


test("legacy default map migrates to the configured public asset host", () => {
  const seedMap = require("../seeders/003-default-map");
  const previous = process.env.MAPS_PUBLIC_URL;
  process.env.MAPS_PUBLIC_URL = "https://campus.1122.academy/maps";
  db.prepare("UPDATE maps SET url=?,map_url=?,play_path=? WHERE slug='1122-campus'")
    .run("https://maps.1122.ae/1122-maps/map-1122-campus.json", "https://maps.1122.ae/1122-maps/map-1122-campus.json", "/_/global/maps.1122.ae/1122-maps/map-1122-campus.json");
  db.prepare("UPDATE settings SET value=? WHERE key='START_ROOM_URL'")
    .run("/_/global/maps.1122.ae/1122-maps/map-1122-campus.json");
  seedMap(db);
  const map = db.prepare("SELECT * FROM maps WHERE slug='1122-campus'").get();
  assert.equal(map.map_url, "https://campus.1122.academy/maps/1122-maps/map-1122-campus.json");
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='START_ROOM_URL'").get().value, map.play_path);
  if (previous === undefined) delete process.env.MAPS_PUBLIC_URL; else process.env.MAPS_PUBLIC_URL = previous;
});


test("private campus status endpoint requires internal token and reflects blocking", async () => {
  const app = require("../server");
  const previous = process.env.ADMIN_INTERNAL_TOKEN;
  process.env.ADMIN_INTERNAL_TOKEN = require("node:crypto").randomBytes(32).toString("hex");
  db.prepare("INSERT INTO campus_users(provider_user_id,status) VALUES ('status-probe','active')").run();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/internal/campus-users/status-probe/status`;
  try {
    assert.equal((await fetch(url)).status, 403);
    const headers = { "x-admin-internal-token": process.env.ADMIN_INTERNAL_TOKEN };
    assert.equal((await (await fetch(url, { headers })).json()).status, "active");
    db.prepare("UPDATE campus_users SET status='blocked' WHERE provider_user_id='status-probe'").run();
    assert.equal((await (await fetch(url, { headers })).json()).status, "blocked");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.prepare("DELETE FROM campus_users WHERE provider_user_id='status-probe'").run();
    if (previous === undefined) delete process.env.ADMIN_INTERNAL_TOKEN; else process.env.ADMIN_INTERNAL_TOKEN = previous;
  }
});
