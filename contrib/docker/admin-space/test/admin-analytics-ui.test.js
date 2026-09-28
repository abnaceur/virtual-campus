const fixturePassword = require("node:crypto").randomBytes(24).toString("hex");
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
process.env.ADMIN_API_TOKEN = "admin-api-test-token";
process.env.PLAY_ADMIN_API_URL = "http://play:3000/api/1122/admin";

test("analytics dashboard page renders values from the campus admin API", async () => {
  const originalFetch = global.fetch;
  let assignedTagRequestSeen = false;
  let removedTagRequestSeen = false;
  let createdTagRequestSeen = false;
  let updatedTagRequestSeen = false;
  let deletedTagRequestSeen = false;
  let exportRequestSeen = false;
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
    if (String(url).includes("/api/1122/admin/attendance/dashboard")) {
      return new Response(JSON.stringify({
        activeUsersNow: 1,
        uniqueAttendees: 6,
        connectedHours: 1.51,
        averageHoursPerAttendee: 0.25,
        totalSessions: 29,
        peakConcurrentUsers: 1,
        dailyTrend: [],
        maps: [],
        cursusSessions: [],
        topUsers: [],
        activityTimeline: []
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/overview")) {
      return new Response(JSON.stringify({
        filters: {},
        period: { timezone: "Asia/Dubai" },
        generatedAt: new Date().toISOString(),
        dataFreshness: { liveDataAt: new Date().toISOString() },
        data: {
          kpis: {
            activeLearnersNow: 11,
            activeStaffAndMentorsNow: 2,
            uniqueLearnersToday: 35,
            attendanceRateToday: null,
            medianConnectedHours: 2.4,
            failedJoinRate: 0.08,
            totalInteractions: 91,
            peerInteractionParticipationRate: 0.62
          },
          attendanceTrend: [{ date: "2026-07-10", connectedHours: 42 }],
          engagementHealthDistribution: { Healthy: 12, Watch: 4, "At risk": 2, Critical: 1 },
          requiresAttention: [{ type: "learner_risk", severity: "warning", title: "2 learners are at risk", description: "Follow up today." }],
          dataQuality: { assignedLearnerRosterAvailable: false, attendanceRateUsesAssignedRoster: false }
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/attendance/trend")) {
      return new Response(JSON.stringify({ data: { points: [{ date: "2026-07-10", connectedHours: 42 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/attendance/matrix")) {
      return new Response(JSON.stringify({ data: { rows: [{ userUuid: "u-1", date: "2026-07-10", connectedHours: 2, sessions: 1, mapCount: 1, state: "target_reached" }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/attendance/hourly")) {
      return new Response(JSON.stringify({ data: { points: [{ bucketStart: "2026-07-10T08:00:00.000Z", uniqueUsers: 9, connectedHours: 4 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/learners")) {
      return new Response(JSON.stringify({ data: { items: [{ userUuid: "u-1", attendanceDate: "2026-07-10", connectedHours: 2, uniquePeerCount: 3, failedJoinCount: 0, risk: { riskLevel: "Watch", riskFactors: { lowAttendance: 25 } } }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/insights")) {
      return new Response(JSON.stringify({ data: { items: [{ type: "learner_risk", severity: "warning", title: "2 learners are at risk", description: "Follow up today." }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/cursus-sessions")) {
      return new Response(JSON.stringify({ data: { items: [{ cursusSessionId: 10, cursusSessionName: "Core July", uniqueAttendees: 35, connectedHours: 81, connectedHoursPerLearner: 2.3, interactionsPerLearnerHour: 1.1, activeUsersNow: 11 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/maps")) {
      return new Response(JSON.stringify({ data: { items: [{ campusMapId: 1, mapName: "Main map", activeUsersNow: 8, uniqueAttendees: 30, connectedHours: 70, sessionCount: 44, interactionsPerLearnerHour: 1.4, averageStayHours: 1.6 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/interactions/network")) {
      return new Response(JSON.stringify({ data: { nodes: [{ id: "u-1", degree: 1 }], edges: [{ source: "u-1", target: "u-2", weight: 3 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/interactions")) {
      return new Response(JSON.stringify({ data: { totalInteractions: 91, participationRate: 0.62, timeline: [{ eventType: "group_join", count: 7 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/connection-quality")) {
      return new Response(JSON.stringify({ data: { joinSuccessRate: 0.96, failedJoinRate: 0.04, expiredSessionCount: 1, duplicateSessionCount: 2, points: [{ bucketStart: "2026-07-10T08:00:00.000Z", failedJoinRate: 0.04 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/analytics/staff-coverage")) {
      return new Response(JSON.stringify({ data: { points: [{ bucketStart: "2026-07-10T08:00:00.000Z", staffConnectedSeconds: 3600 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/attendance/users") && !String(url).includes("/calendar") && !String(url).includes("/days/")) {
      return new Response(JSON.stringify({
        total: 1,
        items: [{ username: "ada", userUuid: "u-1", displayName: "Ada", email: "ada@1122.local", cursusSessionName: "Core July", daysAttended: 2, totalConnectedSeconds: 5400, averageDailySeconds: 2700, firstAttendanceAt: "2026-07-03T08:00:00.000Z", lastAttendanceAt: "2026-07-04T10:30:00.000Z", currentlyOnline: true }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/users/u-1/tags") && (!options.method || options.method === "GET")) {
      return new Response(JSON.stringify({
        adminTags: ["student"],
        effectiveTags: ["student", "staff"]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/attendance/users/u-1/calendar")) {
      return new Response(JSON.stringify({
        user: { userUuid: "u-1", username: "ada", displayName: "Ada", email: "ada@1122.local" },
        month: "2026-07",
        timezone: "Asia/Dubai",
        summary: { daysAttended: 2, totalConnectedSeconds: 12600, averageDailySeconds: 6300 },
        days: [{
          date: "2026-07-03",
          connectedSeconds: 3600,
          sessionCount: 1,
          firstConnectedAt: "2026-07-03T08:00:00.000Z",
          lastDisconnectedAt: "2026-07-03T09:00:00.000Z",
          maps: [{ mapName: "Main map", connectedSeconds: 3600 }]
        }, {
          date: "2026-07-04",
          connectedSeconds: 9000,
          sessionCount: 2,
          firstConnectedAt: "2026-07-04T08:00:00.000Z",
          hasOpenSession: true,
          maps: [{ mapName: "Lab map", connectedSeconds: 9000 }]
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/attendance/users/u-1/days/2026-07-04")) {
      return new Response(JSON.stringify({
        date: "2026-07-04",
        connectedSeconds: 9000,
        intervals: [{ start: "2026-07-04T08:00:00.000Z", end: "2026-07-04T10:30:00.000Z", connectedSeconds: 9000 }],
        sessions: [{ sessionId: "s-1" }],
        interactionCount: 4,
        hasOpenSession: true
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/users/u-1") && (!options.method || options.method === "GET")) {
      return new Response(JSON.stringify({
        user: { displayName: "Ada", userUuid: "u-1", email: "ada@1122.local", lastRoomId: "room-a", lastWorld: "world-a", lastSeenAt: new Date().toISOString() },
        tags: ["student"],
        recentSessions: [{ roomName: "Main room", roomId: "room-a", world: "world-a", startedAt: new Date().toISOString(), durationSeconds: 600, joinStatus: "connected" }],
        recentInteractions: [{ eventType: "followRequestMessage", roomName: "Main room", occurredAt: new Date().toISOString() }]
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
    if (String(url).includes("/api/1122/admin/attendance/export")) {
      exportRequestSeen = true;
      assert.equal(String(url).startsWith("http://play:3000/api/1122/admin/attendance/export"), true);
      assert.equal(options.headers.authorization, "Bearer admin-api-test-token");
      return new Response("date,username\n2026-07-10,ada\n", {
        status: 200,
        headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=\"1122-attendance.csv\"" }
      });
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
    if (String(url).includes("/api/1122/admin/tags") && (!options.method || options.method === "GET")) {
      return new Response(JSON.stringify({
        items: [{
          slug: "staff",
          label: "Staff",
          description: "1122 team member",
          category: "identity",
          color: "#1B6EF3",
          textColor: "#FFFFFF",
          visualBadgeEnabled: true,
          system: true,
          active: true,
          sortOrder: 10,
          usageCount: 2,
          assignedUsersCount: 2,
          onlineUsersCount: 1
        }, {
          slug: "mentor",
          label: "Mentor",
          description: "Mentor profile",
          category: "community",
          color: "#7C3AED",
          textColor: "#FFFFFF",
          visualBadgeEnabled: false,
          system: true,
          active: true,
          sortOrder: 70,
          usageCount: 1,
          assignedUsersCount: 1,
          onlineUsersCount: 0
        }, {
          slug: "coach",
          label: "Coach",
          description: "Custom coach tag",
          category: "community",
          color: "#1B6EF3",
          textColor: "#FFFFFF",
          visualBadgeEnabled: false,
          system: false,
          active: false,
          sortOrder: 150,
          usageCount: 0,
          assignedUsersCount: 0,
          onlineUsersCount: 0
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/tags/coach") && options.method === "PATCH") {
      updatedTagRequestSeen = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/api/1122/admin/tags/coach") && options.method === "DELETE") {
      deletedTagRequestSeen = true;
      return new Response(null, { status: 204 });
    }
    if (String(url).includes("/api/1122/admin/tags") && options.method === "POST") {
      createdTagRequestSeen = true;
      return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } });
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
    require("../bootstrap-admin").bootstrapAdmin(db, fixturePassword);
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
        body: new URLSearchParams({ _csrf: loginToken, email: "abdeljalil@1122.academy", password: fixturePassword, next: "/" })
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

      const tagsPage = await fetch(`${base}/admin/tags`, { headers: { cookie } });
      const tagsHtml = await tagsPage.text();
      assert.match(tagsHtml, /Tags Management/);
      assert.match(tagsHtml, /Tag Library/);
      assert.match(tagsHtml, /Live Badge Preview/);
      assert.match(tagsHtml, /Staff/);
      assert.match(tagsHtml, /View users/);
      assert.match(tagsHtml, /All categories/);

      const filteredTagsPage = await fetch(`${base}/admin/tags?status=visual&category=identity`, { headers: { cookie } });
      const filteredTagsHtml = await filteredTagsPage.text();
      assert.match(filteredTagsHtml, /Visual badge/);
      assert.doesNotMatch(filteredTagsHtml, /Coach/);

      const usersPage = await fetch(`${base}/admin/users`, { headers: { cookie } });
      const usersHtml = await usersPage.text();
      assert.match(usersHtml, /Campus users/);
      assert.match(usersHtml, /Assign tag/);
      const usersCsrf = usersHtml.match(/name="_csrf" value="([^"]+)"/)[1];

      const userDetailPage = await fetch(`${base}/admin/users/u-1`, { headers: { cookie } });
      const userDetailHtml = await userDetailPage.text();
      assert.match(userDetailHtml, /Assigned tags/);
      assert.match(userDetailHtml, /Effective tags/);

      const attendancePage = await fetch(`${base}/admin/attendance?timezone=Asia%2FDubai`, { headers: { cookie } });
      const attendanceHtml = await attendancePage.text();
      assert.match(attendanceHtml, /class="card attendance-page attendance-overview"/);
      assert.match(attendanceHtml, /class="attendance-toolbar"/);
      assert.match(attendanceHtml, /class="summary-grid attendance-metrics overview-metrics"/);
      assert.match(attendanceHtml, /Users online now/);
      assert.match(attendanceHtml, /Timezone: Asia\/Dubai/);

      const decisionPage = await fetch(`${base}/admin/analytics?timezone=Asia%2FDubai`, { headers: { cookie } });
      const decisionHtml = await decisionPage.text();
      assert.match(decisionHtml, /Decision Intelligence/);
      assert.match(decisionHtml, /Assigned roster required/);
      assert.match(decisionHtml, /Roster needed/);
      assert.match(decisionHtml, /2 learners are at risk/);
      assert.match(decisionHtml, /workspace-tabs/);
      assert.doesNotMatch(decisionHtml, /admin-api-test-token/);
      assert.doesNotMatch(decisionHtml, /http:\/\/play:3000/);

      const learnerRiskPage = await fetch(`${base}/admin/analytics/learners?timezone=Asia%2FDubai`, { headers: { cookie } });
      const learnerRiskHtml = await learnerRiskPage.text();
      assert.match(learnerRiskHtml, /Learner Risk/);
      assert.match(learnerRiskHtml, /Explainable rules/);

      const platformPage = await fetch(`${base}/admin/analytics/platform?timezone=Asia%2FDubai`, { headers: { cookie } });
      const platformHtml = await platformPage.text();
      assert.match(platformHtml, /Platform Quality/);
      assert.match(platformHtml, /Join success/);

      const attendanceCalendarPage = await fetch(`${base}/admin/attendance/users/u-1?month=2026-07&timezone=Asia%2FDubai&date=2026-07-04`, { headers: { cookie } });
      const attendanceCalendarHtml = await attendanceCalendarPage.text();
      assert.match(attendanceCalendarHtml, /\/public\/attendance\.css/);
      assert.match(attendanceCalendarHtml, /class="card attendance-page attendance-user-page"/);
      assert.match(attendanceCalendarHtml, /class="summary-grid attendance-metrics user-metrics"/);
      assert.match(attendanceCalendarHtml, /metric-card/);
      assert.match(attendanceCalendarHtml, /class="attendance-calendar"/);
      assert.match(attendanceCalendarHtml, /class="calendar-grid"/);
      assert.match(attendanceCalendarHtml, /intensity-4/);
      assert.match(attendanceCalendarHtml, /live-dot/);
      assert.match(attendanceCalendarHtml, /Lab map/);
      assert.doesNotMatch(attendanceCalendarHtml, /<th>Date<\/th><th>Hours<\/th><th>Sessions<\/th><th>Maps<\/th>/);

      const reportsPage = await fetch(`${base}/admin/reports`, { headers: { cookie } });
      const reportsHtml = await reportsPage.text();
      assert.match(reportsHtml, /Download CSV/);
      assert.doesNotMatch(reportsHtml, /admin-api-test-token/);
      assert.doesNotMatch(reportsHtml, /http:\/\/play:3000/);
      assert.doesNotMatch(reportsHtml, /\/api\/1122\/admin\/attendance\/export/);

      const exportDownload = await fetch(`${base}/admin/reports/attendance/download?format=csv`, { headers: { cookie } });
      assert.equal(exportDownload.status, 200);
      assert.equal(await exportDownload.text(), "date,username\n2026-07-10,ada\n");
      assert.equal(exportRequestSeen, true);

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

      const createTagPage = await fetch(`${base}/admin/tags`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: usersCsrf, slug: "coach-plus", label: "Coach Plus", category: "community", color: "#1B6EF3", textColor: "#FFFFFF", active: "true" })
      });
      assert.equal(createTagPage.status, 302);
      assert.equal(createdTagRequestSeen, true);

      const updateTagPage = await fetch(`${base}/admin/tags/coach`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: usersCsrf, label: "Coach", description: "Updated", category: "community", color: "#1B6EF3", textColor: "#FFFFFF", sortOrder: "150", active: "true" })
      });
      assert.equal(updateTagPage.status, 302);
      assert.equal(updatedTagRequestSeen, true);

      const deleteTagPage = await fetch(`${base}/admin/tags/coach/delete`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: usersCsrf })
      });
      assert.equal(deleteTagPage.status, 302);
      assert.equal(deletedTagRequestSeen, true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    global.fetch = originalFetch;
  }
});
