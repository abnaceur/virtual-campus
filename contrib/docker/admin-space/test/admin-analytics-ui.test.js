const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "1122-admin-analytics-ui-"));
process.env.ADMIN_DB_PATH = path.join(directory, "admin.sqlite");
process.env.OAUTH_RUNTIME_CONFIG = path.join(directory, "oauth-config.json");
process.env.ADMIN_ENCRYPTION_KEY = "test-encryption-key";
process.env.ADMIN_SESSION_SECURE = "false";
process.env.ADMIN_SESSION_SECRET = "test-session-secret";

test("analytics dashboard page renders values from the campus admin API", async () => {
  const originalFetch = global.fetch;
  let assignedTagRequestSeen = false;
  let removedTagRequestSeen = false;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes("/api/1122/admin/dashboard/summary")) {
      return new Response(JSON.stringify({
        activeUsers: 12,
        activeSessions: 14,
        usersToday: 54,
        sessionsToday: 71,
        averageSessionMinutes: 38,
        totalAttendanceHours: 126,
        topRooms: [{ roomId: "room-a", world: "world-a", sessions: 5, durationSeconds: 3600 }],
        topInteractions: [{ eventType: "followRequestMessage", count: 9 }],
        staffOnline: 3
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/live-users")) {
      return new Response(JSON.stringify({
        items: [{ displayName: "Ada", userUuid: "u-1", tags: ["staff"], roomName: "Main room", roomId: "room-a", world: "world-a", currentDurationSeconds: 600, lastSeenAt: new Date().toISOString() }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/users") && (!options.method || options.method === "GET")) {
      return new Response(JSON.stringify({
        items: [{ displayName: "Ada", userUuid: "u-1", email: "ada@1122.local", tags: ["student"], lastRoomId: "room-a", lastWorld: "world-a", lastSeenAt: new Date().toISOString() }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/interactions")) {
      return new Response(JSON.stringify({
        items: [{ eventType: "followRequestMessage", actorDisplayName: "Ada", occurredAt: new Date().toISOString() }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/audit-logs")) {
      return new Response(JSON.stringify({
        items: [{
          adminEmail: "admin@1122.local",
          adminUserUuid: "admin-1",
          action: "tag_assigned",
          targetType: "user",
          targetId: "u-1",
          before: {},
          after: { tag: "staff" },
          ipHash: "hashed-ip",
          createdAt: new Date().toISOString()
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/users/u-1/tags/staff") && options.method === "DELETE") {
      removedTagRequestSeen = true;
      return new Response(null, { status: 204 });
    }
    if (String(url).includes("/api/1122/admin/users/u-1/tags") && options.method === "POST") {
      assignedTagRequestSeen = true;
      return new Response(null, { status: 204 });
    }
    return originalFetch(url, options);
  };

  try {
    const app = require("../server");
    const { db } = require("../db");
    db.prepare("UPDATE admin_users SET must_change_password=0 WHERE email=?").run("abdeljalil@1122.academy");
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
        body: new URLSearchParams({ _csrf: loginToken, email: "abdeljalil@1122.academy", password: "changeme_pasword", next: "/" })
      });
      const cookie = authenticated.headers.get("set-cookie").split(";")[0];
      const page = await fetch(`${base}/admin/dashboard`, { headers: { cookie } });
      const html = await page.text();

      assert.match(html, /Campus insights/);
      assert.match(html, /126/);
      assert.match(html, /followRequestMessage/);
      assert.match(html, /Ada/);

      const auditPage = await fetch(`${base}/admin/audit`, { headers: { cookie } });
      const auditHtml = await auditPage.text();
      assert.match(auditHtml, /Campus audit/);
      assert.match(auditHtml, /tag_assigned/);
      assert.match(auditHtml, /admin@1122\.local/);
      assert.match(auditHtml, /staff/);

      const usersPage = await fetch(`${base}/admin/users`, { headers: { cookie } });
      const usersHtml = await usersPage.text();
      assert.match(usersHtml, /Campus users/);
      const usersCsrf = usersHtml.match(/name="_csrf" value="([^"]+)"/)[1];

      const addTag = await fetch(`${base}/admin/users/u-1/tags`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: usersCsrf, tag: "staff" })
      });
      assert.equal(addTag.status, 302);
      assert.equal(assignedTagRequestSeen, true);

      const removeTag = await fetch(`${base}/admin/users/u-1/tags/staff/delete`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: usersCsrf })
      });
      assert.equal(removeTag.status, 302);
      assert.equal(removedTagRequestSeen, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    global.fetch = originalFetch;
  }
});
