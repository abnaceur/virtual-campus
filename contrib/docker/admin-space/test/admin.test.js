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

test("seeders are idempotent and seed the required super admin", () => {
  const seedAdmin = require("../seeders/001-default-admin");
  const seedSettings = require("../seeders/002-default-settings");
  seedAdmin(db); seedAdmin(db); seedSettings(db, encrypt); seedSettings(db, encrypt);
  const admin = db.prepare("SELECT * FROM admin_users WHERE email=?").get("abdeljalil@1122.academy");
  assert.equal(admin.role, "SUPER_ADMIN");
  assert.equal(admin.must_change_password, 1);
  assert.ok(bcrypt.compareSync("changeme_pasword", admin.password_hash));
  assert.equal(db.prepare("SELECT COUNT(*) count FROM admin_users").get().count, 1);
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
  assert.ok(runtime.session_secret);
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

test("seeded admin signs in locally and is forced to replace the temporary password", async () => {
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
      body: new URLSearchParams({ _csrf: token, email: "abdeljalil@1122.academy", password: "changeme_pasword", next: "/" })
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/");
    const authenticatedCookie = response.headers.get("set-cookie").split(";")[0];
    const protectedResponse = await fetch(`${base}/`, { redirect: "manual", headers: { cookie: authenticatedCookie } });
    assert.equal(protectedResponse.status, 302);
    assert.equal(protectedResponse.headers.get("location"), "/change-password");
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
