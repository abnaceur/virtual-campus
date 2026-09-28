const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const path = require("path");
const { db, encrypt, decrypt, audit, getOAuthConfig, exportOAuthConfig } = require("./db");

require("./seeders/001-default-admin")(db);
require("./seeders/002-default-settings")(db, encrypt);
require("./seeders/003-default-map")(db);
exportOAuthConfig();

const app = express();
const port = Number(process.env.PORT || 3003);
const roles = ["SUPER_ADMIN", "CAMPUS_ADMIN", "MAP_MANAGER", "USER_MANAGER", "CONFIG_MANAGER"];
const statuses = ["active", "inactive", "blocked"];

class SqliteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare("SELECT session_json FROM admin_sessions WHERE sid=? AND expires_at>?").get(sid, Date.now());
      callback(null, row ? JSON.parse(row.session_json) : null);
    } catch (error) { callback(error); }
  }
  set(sid, value, callback = () => {}) {
    try {
      const expires = value.cookie?.expires ? new Date(value.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare("INSERT INTO admin_sessions (sid,session_json,expires_at) VALUES (?,?,?) ON CONFLICT(sid) DO UPDATE SET session_json=excluded.session_json,expires_at=excluded.expires_at").run(sid, JSON.stringify(value), expires);
      callback();
    } catch (error) { callback(error); }
  }
  destroy(sid, callback = () => {}) { try { db.prepare("DELETE FROM admin_sessions WHERE sid=?").run(sid); callback(); } catch (error) { callback(error); } }
  touch(sid, value, callback = () => {}) {
    try { const expires = value.cookie?.expires ? new Date(value.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000; db.prepare("UPDATE admin_sessions SET expires_at=? WHERE sid=?").run(expires, sid); callback(); } catch (error) { callback(error); }
  }
}
const sessionStore = new SqliteSessionStore();
setInterval(() => db.prepare("DELETE FROM admin_sessions WHERE expires_at<=?").run(Date.now()), 60 * 60 * 1000).unref();

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.urlencoded({ extended: false, limit: "256kb" }));
app.use(express.json({ limit: "256kb" }));
app.use("/public", express.static(path.join(__dirname, "public"), { maxAge: "1h" }));
app.use(session({
  name: "1122.admin.sid",
  secret: process.env.ADMIN_SESSION_SECRET || "dev-1122-admin-session-secret",
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.ADMIN_SESSION_SECURE === "true", maxAge: 8 * 60 * 60 * 1000 }
}));

function h(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}
function csrf(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString("hex");
  return `<input type="hidden" name="_csrf" value="${req.session.csrf}">`;
}
function verifyCsrf(req, res, next) {
  const provided = Buffer.from(String(req.body._csrf || ""));
  const expected = Buffer.from(String(req.session.csrf || ""));
  if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return res.status(403).send("Invalid form token");
  }
  next();
}
function flash(req, type, message) { req.session.flash = { type, message }; }
function takeFlash(req) { const value = req.session.flash; delete req.session.flash; return value; }
function requireAuth(req, res, next) {
  if (!req.session.admin) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  const user = db.prepare("SELECT id, email, full_name, role, status, must_change_password FROM admin_users WHERE id = ?").get(req.session.admin.id);
  if (!user || user.status !== "active") return req.session.destroy(() => res.redirect("/login"));
  req.admin = user;
  if (user.must_change_password && req.path !== "/change-password" && req.path !== "/logout") return res.redirect("/change-password");
  next();
}
function requireRoles(...allowed) {
  return (req, res, next) => req.admin.role === "SUPER_ADMIN" || allowed.includes(req.admin.role) ? next() : res.status(403).send(page(req, "Access denied", `<section class="card"><h2>Access denied</h2><p>Your role cannot perform this action.</p></section>`));
}
function selected(value, expected) { return value === expected ? " selected" : ""; }
function checked(value) { return value ? " checked" : ""; }
function badge(status) { return `<span class="badge ${h(status)}">${h(status)}</span>`; }
function learnerOAuthScopes(value) {
  const scopes = new Set(String(value || "").trim().split(/\s+/).filter(Boolean));
  for (const required of ["openid", "profile", "email", "cursus"]) scopes.add(required);
  return Array.from(scopes).join(" ");
}
function oauthPresets() {
  const sharedBase = String(process.env.P2P_OAUTH_SHARED_BASE_URL || `http://${process.env.P2P_OAUTH_SERVICE_HOST || "p2p-gateway"}:${process.env.P2P_OAUTH_SERVICE_PORT || "3000"}`).replace(/\/$/, "");
  const productionBase = String(process.env.P2P_OAUTH_PRODUCTION_BASE_URL || process.env.OAUTH_PROVIDER_BASE_URL || "").replace(/\/$/, "");
  return {
    local_host_gateway: { token_endpoint_auth_method: "client_secret_post", authorization_url: "http://host.docker.internal:3001/v1/oauth/authorize", token_url: "http://host.docker.internal:3001/v1/oauth/token", user_info_url: "http://host.docker.internal:3001/v1/oauth/userinfo", redirect_uri: "https://play.1122.localhost/oauth/callback", scopes: "openid profile email cursus", public_domain: "play.1122.localhost", session_domain: ".1122.localhost", session_secure: true },
    shared_docker: { token_endpoint_auth_method: "client_secret_post", authorization_url: `${sharedBase}/v1/oauth/authorize`, token_url: `${sharedBase}/v1/oauth/token`, user_info_url: `${sharedBase}/v1/oauth/userinfo`, redirect_uri: "https://play.1122.localhost/oauth/callback", scopes: "openid profile email cursus", public_domain: "play.1122.localhost", session_domain: ".1122.localhost", session_secure: true },
    production: { token_endpoint_auth_method: "client_secret_post", authorization_url: `${productionBase}/v1/oauth/authorize`, token_url: `${productionBase}/v1/oauth/token`, user_info_url: `${productionBase}/v1/oauth/userinfo`, redirect_uri: "https://campus.1122.academy/oauth/callback", scopes: "openid profile email cursus", public_domain: "campus.1122.academy", session_domain: "campus.1122.academy", session_secure: true }
  };
}
const campusAdminApiBase = String(process.env.PLAY_ADMIN_API_URL || "http://play:3000/api/1122/admin").replace(/\/$/, "");
function campusAdminHeaders(extra = {}) {
  const headers = { accept: "application/json", ...extra };
  const token = process.env.VC_ADMIN_API_TOKEN || process.env.ADMIN_API_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}
function queryString(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, value);
  }
  const value = search.toString();
  return value ? `?${value}` : "";
}
async function campusApi(pathname, options = {}) {
  const response = await fetch(`${campusAdminApiBase}${pathname}`, {
    ...options,
    headers: campusAdminHeaders(options.headers || {})
  });
  if (response.status === 204) return null;
  const text = await response.text();
  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");
  let data = null;
  if (text) {
    if (isJson) {
      data = JSON.parse(text);
    } else if (response.ok) {
      throw new Error(`Campus admin API returned non-JSON response for ${pathname}`);
    }
  }
  if (!response.ok) {
    const snippet = text.replace(/\s+/g, " ").slice(0, 140);
    throw new Error(
      data?.error ||
      (isJson
        ? `Campus admin API failed with ${response.status}`
        : `Campus admin API failed with ${response.status} and returned HTML/text instead of JSON. ${snippet}`)
    );
  }
  return data;
}
async function campusApiRaw(pathname, options = {}) {
  const response = await fetch(`${campusAdminApiBase}${pathname}`, {
    ...options,
    headers: campusAdminHeaders(options.headers || {})
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Campus admin API failed with ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 140)}`);
  }
  return response;
}
function adminApiError(error) {
  return `<section class="card"><h2>Campus analytics unavailable</h2><p class="muted">${h(error.message || error)}</p><p class="muted">Check that play is running and that PLAY_ADMIN_API_URL points to /api/1122/admin.</p></section>`;
}
function fmtNumber(value) { return Number(value || 0).toLocaleString("en-US"); }
function fmtDate(value) { return value ? new Date(value).toLocaleString("en-AE", { timeZone: process.env.VC_REPORT_TIMEZONE || "Asia/Dubai" }) : "—"; }
function fmtDuration(seconds) {
  seconds = Number(seconds || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}
function reportTimezone() { return process.env.VC_REPORT_TIMEZONE || "Asia/Dubai"; }
function fmtHours(seconds) { return Math.round((Number(seconds || 0) / 3600) * 100) / 100; }
function localDateString(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function monthLabel(month) {
  const [year, monthIndex] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(Date.UTC(year, monthIndex - 1, 1)));
}
function attendanceIntensity(seconds, maxSeconds) {
  if (!Number(seconds)) return 0;
  if (!maxSeconds) return 1;
  return Math.max(1, Math.min(4, Math.ceil((Number(seconds) / maxSeconds) * 4)));
}
function renderAttendanceCalendarGrid(userUuid, calendar, { month, timezone, selectedDate, detail }) {
  const [year, monthIndex] = month.split("-").map(Number);
  const firstDay = new Date(Date.UTC(year, monthIndex - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  const leadingBlanks = firstDay.getUTCDay();
  const daysByDate = new Map((calendar.days || []).map((day) => [day.date, day]));
  const maxSeconds = Math.max(0, ...(calendar.days || []).map((day) => Number(day.connectedSeconds || 0)));
  const today = localDateString(new Date(), timezone);
  const cells = [];
  for (let index = 0; index < leadingBlanks; index += 1) {
    cells.push(`<div class="calendar-day blank" aria-hidden="true"></div>`);
  }
  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
    const date = `${month}-${String(dayNumber).padStart(2, "0")}`;
    const day = daysByDate.get(date);
    const hasAttendance = Boolean(day);
    const live = Boolean(day?.hasOpenSession || day?.currentlyOnline || day?.live || day?.isLive || (detail?.date === date && detail?.hasOpenSession));
    const maps = (day?.maps || []).map((map) => h(map.mapName || map.mapSlug || map.campusMapId || "Unassigned")).join(", ");
    const intensity = attendanceIntensity(day?.connectedSeconds, maxSeconds);
    cells.push(`<a class="calendar-day intensity-${intensity}${date === selectedDate ? " selected" : ""}${date === today ? " today" : ""}${live ? " live" : ""}" href="/admin/attendance/users/${encodeURIComponent(userUuid)}${queryString({ month, timezone, date })}" aria-label="${h(date)}${hasAttendance ? `, ${fmtDuration(day.connectedSeconds)}` : ", no attendance"}">
      <span class="day-number">${dayNumber}</span>
      ${live ? `<span class="live-dot" title="Live now"></span>` : ""}
      ${hasAttendance ? `<strong>${fmtDuration(day.connectedSeconds)}</strong><small>${fmtNumber(day.sessionCount)} sessions${maps ? ` · ${maps}` : ""}</small>` : `<small>No attendance</small>`}
    </a>`);
  }
  while (cells.length % 7 !== 0) {
    cells.push(`<div class="calendar-day blank" aria-hidden="true"></div>`);
  }
  return `<article class="attendance-calendar">
    <div class="calendar-heading"><div><h2>${h(monthLabel(month))}</h2><p class="muted">Daily intensity is relative to the busiest day in this month.</p></div><div class="calendar-legend"><span class="legend-swatch intensity-1"></span><span class="legend-swatch intensity-2"></span><span class="legend-swatch intensity-3"></span><span class="legend-swatch intensity-4"></span><span class="live-dot"></span></div></div>
    <div class="calendar-weekdays"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
    <div class="calendar-grid">${cells.join("")}</div>
  </article>`;
}
function attendanceQuery(req) {
  return {
    from: String(req.query.from || ""),
    to: String(req.query.to || ""),
    search: String(req.query.search || ""),
    username: String(req.query.username || ""),
    mapId: String(req.query.mapId || ""),
    cursusId: String(req.query.cursusId || ""),
    cursusSessionId: String(req.query.cursusSessionId || ""),
    minimumHours: String(req.query.minimumHours || ""),
    onlineOnly: String(req.query.onlineOnly || ""),
    timezone: String(req.query.timezone || reportTimezone())
  };
}
function decisionQuery(req) {
  return {
    from: String(req.query.from || ""),
    to: String(req.query.to || ""),
    timezone: String(req.query.timezone || reportTimezone()),
    cursusId: String(req.query.cursusId || ""),
    cursusSessionId: String(req.query.cursusSessionId || ""),
    mapId: String(req.query.mapId || ""),
    mapSlug: String(req.query.mapSlug || ""),
    roomId: String(req.query.roomId || ""),
    world: String(req.query.world || ""),
    search: String(req.query.search || ""),
    userUuid: String(req.query.userUuid || ""),
    userStatus: String(req.query.userStatus || ""),
    tag: String(req.query.tag || ""),
    eventCategory: String(req.query.eventCategory || ""),
    minimumHours: String(req.query.minimumHours || ""),
    includeStaff: req.query.includeStaff === "true" ? "true" : "",
    includeDuplicateConnections: req.query.includeDuplicateConnections === "true" ? "true" : "",
    activeUsersOnly: req.query.activeUsersOnly === "true" ? "true" : ""
  };
}
function analyticsFilterForm(filters, action = "/admin/analytics") {
  return `<form class="filters analytics-filters" action="${h(action)}">
    <input type="date" name="from" value="${h(filters.from)}">
    <input type="date" name="to" value="${h(filters.to)}">
    <input name="search" value="${h(filters.search)}" placeholder="Learner search">
    <input name="cursusSessionId" value="${h(filters.cursusSessionId)}" placeholder="Cursus session ID">
    <input name="mapId" value="${h(filters.mapId)}" placeholder="Map ID">
    <input name="eventCategory" value="${h(filters.eventCategory)}" placeholder="Interaction category">
    <input name="minimumHours" value="${h(filters.minimumHours)}" placeholder="Min hours">
    <label class="check"><input type="checkbox" name="includeStaff" value="true"${filters.includeStaff === "true" ? " checked" : ""}> Staff</label>
    <label class="check"><input type="checkbox" name="activeUsersOnly" value="true"${filters.activeUsersOnly === "true" ? " checked" : ""}> Active only</label>
    <input type="hidden" name="timezone" value="${h(filters.timezone)}">
    <button>Apply</button>
  </form>`;
}
function analyticsTabs(req, filters) {
  const tabs = [
    ["/admin/analytics", "Executive"],
    ["/admin/analytics/attendance", "Attendance"],
    ["/admin/analytics/learners", "Learner risk"],
    ["/admin/analytics/cursus-sessions", "Cursus"],
    ["/admin/analytics/maps", "Maps"],
    ["/admin/analytics/interactions", "Community"],
    ["/admin/analytics/platform", "Platform"]
  ];
  return `<nav class="workspace-tabs">${tabs.map(([href, label]) => `<a class="${req.path === href ? "active" : ""}" href="${href}${queryString(filters)}">${h(label)}</a>`).join("")}</nav>`;
}
function kpiCard(label, value, context = "") {
  return `<article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>${h(label)}</small><strong>${h(value ?? "—")}</strong><span>${h(context)}</span></article>`;
}
function percent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return `${Math.round(Number(value) * 1000) / 10}%`;
}
function envelopeData(response) { return response?.data || {}; }
function riskBadge(level) {
  const normalized = String(level || "Insufficient data").toLowerCase().replace(/\s+/g, "-");
  return `<span class="risk-badge ${h(normalized)}">${h(level || "Insufficient data")}</span>`;
}
function insightCards(items = []) {
  return items.length ? items.map((item) => `<article class="insight-card ${h(item.severity || "info")}"><small>${h(item.type || "insight")}</small><strong>${h(item.title || "Insight")}</strong><p>${h(item.description || "")}</p></article>`).join("") : `<p class="muted">No deterministic findings for this filter.</p>`;
}
function miniBars(points = [], key = "connectedHours", labelKey = "date") {
  const values = points.map((point) => Number(point[key] || 0));
  const max = Math.max(1, ...values);
  return `<div class="mini-chart">${points.slice(-14).map((point) => `<div class="mini-bar" title="${h(point[labelKey] || point.bucketStart || "")}: ${h(point[key] || 0)}"><span style="height:${Math.max(5, (Number(point[key] || 0) / max) * 100)}%"></span><small>${h(String(point[labelKey] || "").slice(5) || new Date(point.bucketStart || Date.now()).getHours())}</small></div>`).join("") || `<p class="muted">No chart data.</p>`}</div>`;
}
function fmtJson(value) {
  if (!value || (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
function campusApiMessage(error) {
  const code = String(error?.message || "");
  const messages = {
    TAG_NOT_FOUND: "This tag does not exist.",
    TAG_INACTIVE: "This tag is inactive and cannot be assigned.",
    TAG_ALREADY_ASSIGNED: "This user already has that tag.",
    TAG_NOT_ASSIGNED: "This user does not currently have that tag.",
    SYSTEM_TAG_CANNOT_BE_DELETED: "System tags cannot be deleted.",
    INVALID_TAG_SLUG: "Only lowercase letters, numbers, and hyphens are allowed in tag slugs.",
    INVALID_COLOR: "Colors must use the #RRGGBB hex format.",
    TAG_ALREADY_EXISTS: "A tag with this slug already exists.",
    TAG_LABEL_REQUIRED: "Tag label is required.",
    TAG_CATEGORY_REQUIRED: "Tag category is required."
  };
  return messages[code] || error?.message || "Campus admin API request failed.";
}
function normalizeTagDefinitions(items = []) {
  return Object.fromEntries(items.map((tag) => [tag.slug, tag]));
}
function tagPills(tags = [], definitions = {}) {
  return tags.length ? tags.map((tag) => {
    const definition = definitions[tag];
    const style = definition ? ` style="background:${h(definition.color)};color:${h(definition.textColor)}"` : "";
    return `<span class="tag-pill${tag === "staff" ? " staff" : ""}"${style}>${h((definition?.label || tag).toUpperCase())}</span>`;
  }).join("") : `<span class="muted">—</span>`;
}
function tagSelectOptions(items = [], selectedValue = "") {
  return items
    .filter((tag) => tag.active)
    .map((tag) => `<option value="${h(tag.slug)}"${selected(tag.slug, selectedValue)}>${h(tag.label)}${tag.visualBadgeEnabled ? " · visual" : ""}</option>`)
    .join("");
}
function tagPreview(tag) {
  return `<span class="tag-preview" style="background:${h(tag.color || "#EEF1F5")};color:${h(tag.textColor || "#172033")}">${h((tag.label || tag.slug || "").toUpperCase())}</span>`;
}
const analyticsSettings = [
  { key: "VC_ANALYTICS_ENABLED", label: "Analytics enabled", type: "boolean", description: "Turns 1122 attendance and interaction capture on or off." },
  { key: "VC_ANALYTICS_DB_URL", label: "Analytics database URL", type: "string", description: "PostgreSQL connection string for durable analytics storage." },
  { key: "VC_ANALYTICS_RETENTION_DAYS", label: "Retention days", type: "number", description: "Retention target for detailed analytics records." },
  { key: "VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS", label: "Movement sample seconds", type: "number", description: "Minimum seconds between sampled movement captures." },
  { key: "VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD", label: "Movement distance threshold", type: "number", description: "Minimum movement delta before recording sampled movement." },
  { key: "VC_ANALYTICS_CAPTURE_INTERACTIONS", label: "Capture interactions", type: "boolean", description: "Captures whitelisted user interaction events." },
  { key: "VC_ANALYTICS_CAPTURE_MOVEMENT", label: "Capture movement", type: "boolean", description: "Enables sampled movement capture." },
  { key: "VC_STAFF_BADGE_ENABLED", label: "Staff badge enabled", type: "boolean", description: "Controls whether the blue staff badge is rendered in-world." },
  { key: "VC_STAFF_BADGE_LABEL", label: "Staff badge label", type: "string", description: "Visible label shown beside staff users." },
  { key: "VC_STAFF_BADGE_BACKGROUND", label: "Staff badge background", type: "string", description: "Badge background color in hex format." },
  { key: "VC_STAFF_BADGE_TEXT", label: "Staff badge text color", type: "string", description: "Badge text color in hex format." },
  { key: "VC_REPORT_TIMEZONE", label: "Report timezone", type: "string", description: "Timezone used for admin reporting and display." }
];
function getSettingValue(key, fallback = "") {
  const row = db.prepare("SELECT value, is_secret FROM settings WHERE key = ?").get(key);
  if (!row) return fallback;
  return row.is_secret ? "" : row.value;
}
function upsertSettingValue(key, value, type = "string", category = "general", isSecret = false) {
  const existing = db.prepare("SELECT id, value, is_secret FROM settings WHERE key = ?").get(key);
  let storedValue = value;
  if (isSecret) storedValue = !value && existing?.is_secret ? existing.value : encrypt(value);
  if (existing) {
    db.prepare("UPDATE settings SET value=?, type=?, category=?, is_secret=?, updated_at=CURRENT_TIMESTAMP WHERE key=?")
      .run(storedValue, type, category, isSecret ? 1 : 0, key);
  } else {
    db.prepare("INSERT INTO settings (key, value, type, category, is_secret) VALUES (?, ?, ?, ?, ?)")
      .run(key, storedValue, type, category, isSecret ? 1 : 0);
  }
}
function getSecretSetting(key) {
  const row = db.prepare("SELECT value, is_secret FROM settings WHERE key = ?").get(key);
  if (!row) return "";
  return row.is_secret ? decrypt(row.value) : row.value;
}
function gatewayConfig() {
  const gateway_base_url = getSettingValue("GATEWAY_BASE_URL", "");
  return {
    gateway_base_url,
    token_url: getSettingValue("GATEWAY_TOKEN_URL", gateway_base_url ? `${gateway_base_url.replace(/\/$/, "")}/v1/oauth/token` : ""),
    client_id: getSettingValue("GATEWAY_CLIENT_ID", ""),
    client_secret: getSecretSetting("GATEWAY_CLIENT_SECRET"),
    token_endpoint_auth_method: getSettingValue("GATEWAY_TOKEN_AUTH_METHOD", "client_secret_post"),
    scopes: getSettingValue("GATEWAY_SCOPES", "cursus.read.any"),
    status: getSettingValue("GATEWAY_STATUS", "disabled")
  };
}
let gatewayTokenCache = null;
let gatewaySyncInFlight = false;
function clearGatewayTokenCache() { gatewayTokenCache = null; }
function sanitizeGatewayErrorMessage(message) {
  return String(message || "Gateway request failed")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/(client_secret=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(access_token["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]");
}
function gatewayErrorFor(status, data, fallback) {
  const raw = data?.error_description || data?.message || data?.error || fallback;
  let prefix = "";
  if (status === 400 && /unknown|inactive.*scope|scope/i.test(raw)) prefix = "Invalid scope: ";
  else if (status === 401 && /service application/i.test(raw)) prefix = "Invalid client type: ";
  else if (status === 401) prefix = "Invalid client credentials: ";
  else if (status === 403) prefix = "Insufficient permission: ";
  else if (status === 404) prefix = "Endpoint not found: ";
  return new Error(sanitizeGatewayErrorMessage(`${prefix}${raw}`));
}
function fetchTimeoutOptions(options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    options: { ...options, signal: controller.signal },
    done: () => clearTimeout(timer)
  };
}
async function getGatewayServiceToken() {
  const config = gatewayConfig();
  if (config.status !== "enabled") throw new Error("Gateway integration is disabled");
  if (!config.token_url || !config.client_id || !config.client_secret) throw new Error("Gateway integration is not configured");
  if (gatewayTokenCache && gatewayTokenCache.expiresAt > Date.now() + 60_000) return gatewayTokenCache.accessToken;
  const body = new URLSearchParams({ grant_type: "client_credentials", scope: config.scopes });
  const headers = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
  if (config.token_endpoint_auth_method === "client_secret_basic") {
    headers.authorization = `Basic ${Buffer.from(`${config.client_id}:${config.client_secret}`).toString("base64")}`;
  } else {
    body.set("client_id", config.client_id);
    body.set("client_secret", config.client_secret);
  }
  const request = fetchTimeoutOptions({ method: "POST", headers, body });
  try {
    const response = await fetch(config.token_url, request.options);
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok || !data.access_token) throw gatewayErrorFor(response.status, data, `Gateway token endpoint failed with HTTP ${response.status}`);
    const expiresIn = Math.max(0, Number(data.expires_in || 900));
    gatewayTokenCache = { accessToken: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
    return gatewayTokenCache.accessToken;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Network failure: Gateway token request timed out");
    if (error instanceof SyntaxError) throw new Error("Token endpoint failure: Gateway token endpoint returned malformed JSON");
    if (/fetch failed|getaddrinfo|ENOTFOUND|EAI_AGAIN/i.test(error?.message || "")) throw new Error(`DNS failure: ${sanitizeGatewayErrorMessage(error.message)}`);
    throw new Error(sanitizeGatewayErrorMessage(error.message));
  } finally {
    request.done();
  }
}
async function gatewayGet(pathname) {
  const config = gatewayConfig();
  const token = await getGatewayServiceToken();
  const base = config.gateway_base_url.replace(/\/$/, "");
  const request = fetchTimeoutOptions({ headers: { accept: "application/json", authorization: `Bearer ${token}` } });
  try {
    const response = await fetch(`${base}${pathname}`, request.options);
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) throw gatewayErrorFor(response.status, data, `Gateway endpoint failed with HTTP ${response.status}`);
    return data;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Network failure: Gateway endpoint request timed out");
    if (error instanceof SyntaxError) throw new Error("Malformed response: Gateway returned non-JSON or invalid JSON");
    if (/fetch failed|getaddrinfo|ENOTFOUND|EAI_AGAIN/i.test(error?.message || "")) throw new Error(`DNS failure: ${sanitizeGatewayErrorMessage(error.message)}`);
    throw new Error(sanitizeGatewayErrorMessage(error.message));
  } finally {
    request.done();
  }
}
const gatewaySessionStatuses = new Set(["planned", "active", "completed", "archived"]);
function validateGatewayCursusSessionsResponse(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Malformed response: top-level Gateway response must be an object");
  if (!Array.isArray(data.sessions)) throw new Error("Malformed response: sessions must be an array");
  if (!Number.isFinite(Number(data.total)) || Number(data.total) < 0) throw new Error("Malformed response: total must be a non-negative number");
  if (Number(data.total) !== data.sessions.length) throw new Error("Malformed response: total must equal sessions.length");
  const seen = new Set();
  for (const [index, session] of data.sessions.entries()) {
    if (!session || typeof session !== "object" || Array.isArray(session)) throw new Error(`Malformed response: session ${index + 1} must be an object`);
    if (!Number.isFinite(Number(session.cursus_id))) throw new Error(`Malformed response: session ${index + 1} has invalid cursus_id`);
    if (!Number.isFinite(Number(session.cursus_session_id))) throw new Error(`Malformed response: session ${index + 1} has invalid cursus_session_id`);
    if (seen.has(Number(session.cursus_session_id))) throw new Error(`Malformed response: duplicate cursus_session_id ${session.cursus_session_id}`);
    seen.add(Number(session.cursus_session_id));
    if (!String(session.cursus_name || "").trim()) throw new Error(`Malformed response: session ${index + 1} has empty cursus_name`);
    if (!String(session.cursus_session_name || "").trim()) throw new Error(`Malformed response: session ${index + 1} has empty cursus_session_name`);
    if (!gatewaySessionStatuses.has(session.status)) throw new Error(`Malformed response: session ${index + 1} has invalid status`);
    for (const field of ["start_at", "end_at"]) {
      if (session[field] !== null && session[field] !== undefined && Number.isNaN(new Date(session[field]).getTime())) {
        throw new Error(`Malformed response: session ${index + 1} has invalid ${field}`);
      }
    }
  }
  return data.sessions.map((session) => ({
    cursus_id: Number(session.cursus_id),
    cursus_session_id: Number(session.cursus_session_id),
    cursus_name: String(session.cursus_name),
    cursus_session_name: String(session.cursus_session_name),
    cursus_session_slug: session.cursus_session_slug == null ? null : String(session.cursus_session_slug),
    status: session.status,
    start_at: session.start_at == null ? null : new Date(session.start_at).toISOString(),
    end_at: session.end_at == null ? null : new Date(session.end_at).toISOString()
  }));
}
async function fetchGatewayCursusSessions() {
  const data = await gatewayGet("/v1/integrations/virtual-campus/cursus-sessions?statuses=active,planned");
  const sessions = validateGatewayCursusSessionsResponse(data);
  return { sessions, total: Number(data.total), synced_at: data.synced_at };
}
function syncGatewayCursusSessions(sessions) {
  const now = new Date().toISOString();
  const incoming = new Set(sessions.map((item) => item.cursus_session_id));
  const existingRows = db.prepare("SELECT * FROM gateway_cursus_session_cache").all();
  const existing = new Map(existingRows.map((row) => [Number(row.gateway_cursus_session_id), row]));
  const activePlannedMissing = existingRows.filter((row) => ["active", "planned"].includes(row.status) && !incoming.has(Number(row.gateway_cursus_session_id)));
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let assignmentsRemoved = 0;
  const upsert = db.prepare(`INSERT INTO gateway_cursus_session_cache (gateway_cursus_id,gateway_cursus_session_id,cursus_name,cursus_session_name,cursus_session_slug,status,start_at,end_at,synced_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(gateway_cursus_session_id) DO UPDATE SET gateway_cursus_id=excluded.gateway_cursus_id,cursus_name=excluded.cursus_name,cursus_session_name=excluded.cursus_session_name,cursus_session_slug=excluded.cursus_session_slug,status=excluded.status,start_at=excluded.start_at,end_at=excluded.end_at,synced_at=excluded.synced_at`);
  const archive = db.prepare("UPDATE gateway_cursus_session_cache SET status='archived', synced_at=? WHERE gateway_cursus_session_id=? AND status IN ('active','planned')");
  const archiveAssignments = db.prepare("UPDATE campus_map_cursus_sessions SET status='archived', deleted_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE gateway_cursus_session_id=? AND status='active' AND deleted_at IS NULL");
  db.transaction(() => {
    for (const item of sessions) {
      const current = existing.get(item.cursus_session_id);
      if (!current) created += 1;
      else if (
        Number(current.gateway_cursus_id) === item.cursus_id &&
        current.cursus_name === item.cursus_name &&
        current.cursus_session_name === item.cursus_session_name &&
        (current.cursus_session_slug || null) === item.cursus_session_slug &&
        current.status === item.status &&
        (current.start_at || null) === item.start_at &&
        (current.end_at || null) === item.end_at
      ) unchanged += 1;
      else updated += 1;
      upsert.run(item.cursus_id, item.cursus_session_id, item.cursus_name, item.cursus_session_name, item.cursus_session_slug, item.status, item.start_at, item.end_at, now);
    }
    for (const row of activePlannedMissing) {
      archive.run(now, row.gateway_cursus_session_id);
      assignmentsRemoved += archiveAssignments.run(row.gateway_cursus_session_id).changes;
    }
  })();
  return { remoteCount: sessions.length, total: sessions.length, created, updated, unchanged, archived: activePlannedMissing.length, deleted: 0, assignmentsRemoved, completedAt: now, syncedAt: now };
}
function gatewaySyncIntervalMs() {
  const configured = Number(process.env.GATEWAY_SYNC_INTERVAL_MS || getSettingValue("GATEWAY_SYNC_INTERVAL_MS", "900000"));
  return Number.isFinite(configured) ? Math.max(configured, 60_000) : 900_000;
}
async function runGatewayCursusSessionSync({ adminUserId = null, source = "scheduled" } = {}) {
  if (gatewayConfig().status !== "enabled") {
    return { skipped: true, reason: "Gateway integration is disabled." };
  }
  if (gatewaySyncInFlight) {
    return { skipped: true, reason: "Gateway sync is already running." };
  }

  gatewaySyncInFlight = true;
  try {
    const data = await fetchGatewayCursusSessions();
    const summary = syncGatewayCursusSessions(data.sessions);
    const message = `Synced ${summary.remoteCount} cursus sessions: ${summary.created} created, ${summary.updated} updated, ${summary.unchanged} unchanged, ${summary.archived} archived, ${summary.assignmentsRemoved} assignments removed.`;
    upsertSettingValue("GATEWAY_LAST_SYNC_STATUS", "success", "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_SYNC_MESSAGE", message, "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_SYNCED_AT", summary.syncedAt, "string", "integrations");
    audit(adminUserId, source === "manual" ? "SYNC" : "AUTO_SYNC", "gateway_cursus_sessions", "active,planned", summary);
    return { ...summary, skipped: false, message };
  } catch (error) {
    const message = sanitizeGatewayErrorMessage(error.message);
    upsertSettingValue("GATEWAY_LAST_SYNC_STATUS", "failed", "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_SYNC_MESSAGE", message, "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_SYNCED_AT", new Date().toISOString(), "string", "integrations");
    audit(adminUserId, source === "manual" ? "SYNC_FAILED" : "AUTO_SYNC_FAILED", "gateway_cursus_sessions", "active,planned", { message });
    throw new Error(message);
  } finally {
    gatewaySyncInFlight = false;
  }
}
function startGatewayCursusSessionSyncScheduler() {
  const run = () => {
    runGatewayCursusSessionSync({ source: "scheduled" }).catch((error) => {
      console.warn("Gateway scheduled cursus-session sync failed:", error.message);
    });
  };
  setTimeout(run, Math.min(gatewaySyncIntervalMs(), 30_000)).unref();
  setInterval(run, gatewaySyncIntervalMs()).unref();
}
function validatePlayPath(value) {
  const playPath = String(value || "").trim();
  if (!playPath.startsWith("/~/") && !playPath.startsWith("/_/") && !playPath.startsWith("/@/")) throw new Error("play_path must start with /~/, /_/, or /@/");
  return playPath;
}
function playPathFromRemoteMapUrl(mapUrl) {
  try {
    const url = new URL(String(mapUrl || "").trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `/_/global/${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}
function normalizeRemoteGlobalPlayPath(playPath, mapUrl) {
  if (!String(playPath || "").startsWith("/_/")) return playPath;
  return playPathFromRemoteMapUrl(mapUrl) || playPath;
}
function normalizeMapInputPlayPath({ playPath, mapType, mapUrl }) {
  if (mapType === "remote_map_url") return normalizeRemoteGlobalPlayPath(playPath, mapUrl);
  return playPath;
}
function effectiveMapPlayPath(map) {
  const configuredPath = map.play_path || map.url;
  if (map.map_type === "remote_map_url") return normalizeRemoteGlobalPlayPath(configuredPath, map.map_url || map.url);
  return configuredPath;
}
function withEffectivePlayPath(map) {
  if (!map) return map;
  const effectivePlayPath = effectiveMapPlayPath(map);
  return effectivePlayPath === map.play_path ? map : { ...map, play_path: effectivePlayPath };
}
function publicPlayUrl(pathname) {
  if (/^https?:\/\//.test(pathname)) return pathname;
  const domain = getSettingValue("PLAY_PUBLIC_URL", process.env.PLAY_PUBLIC_URL || "https://play.1122.localhost").replace(/\/$/, "");
  return `${domain}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}
function mapPayload(map, assignment = null) {
  const metadata = map.metadata_json ? JSON.parse(map.metadata_json) : {};
  if (assignment) {
    metadata.cursus_id = assignment.gateway_cursus_id;
    metadata.cursus_name = assignment.gateway_cursus_name;
    metadata.cursus_session_id = assignment.gateway_cursus_session_id;
    metadata.cursus_session_name = assignment.gateway_cursus_session_name;
    metadata.campus_map_id = map.id;
    metadata.map_slug = map.slug;
    metadata.map_name = map.name;
  }
  const payload = {
    mapUrl: map.map_url || map.url || null,
    authenticationMandatory: Boolean(map.authentication_mandatory),
    group: assignment ? `cursus-session-${assignment.gateway_cursus_session_id}` : null,
    roomName: assignment?.gateway_cursus_session_name || map.name,
    metadata
  };
  if (map.wam_url) payload.wamUrl = map.wam_url;
  return payload;
}
function findDefaultMap() {
  return withEffectivePlayPath(
    db.prepare("SELECT * FROM maps WHERE is_default=1 AND status='active' AND deleted_at IS NULL ORDER BY priority ASC, id ASC LIMIT 1").get()
      || db.prepare("SELECT * FROM maps WHERE status='active' AND deleted_at IS NULL ORDER BY priority ASC, id ASC LIMIT 1").get()
  );
}
function safeMap(map) {
  return {
    id: String(map.id),
    name: map.name,
    description: map.description || "",
    slug: map.slug || "",
    isDefault: Boolean(map.is_default),
    previewImageUrl: map.preview_image_url || ""
  };
}
function isUsableMap(map) {
  if (!map || map.status !== "active" || map.deleted_at) return false;
  try { validatePlayPath(effectiveMapPlayPath(map)); } catch { return false; }
  return true;
}
function assignedMapsForSession(sessionId) {
  if (!sessionId) return [];
  return db.prepare(`SELECT m.*, a.id assignment_id, a.gateway_cursus_id, a.gateway_cursus_session_id, a.gateway_cursus_name, a.gateway_cursus_session_name
    FROM campus_map_cursus_sessions a JOIN maps m ON m.id = a.campus_map_id
    WHERE a.gateway_cursus_session_id=? AND a.status='active' AND a.deleted_at IS NULL AND m.status='active' AND m.deleted_at IS NULL
    ORDER BY a.priority ASC, m.priority ASC, m.name ASC, m.id ASC`).all(String(sessionId).trim()).map(withEffectivePlayPath).filter(isUsableMap);
}
function resolveAuthenticatedMaps({ cursusSessionId, userId = "" } = {}) {
  const normalizedSessionId = String(cursusSessionId || "").trim();
  let reason = "";
  let session = null;
  let maps = [];
  if (!normalizedSessionId) {
    reason = "missing_cursus_session";
  } else {
    session = db.prepare("SELECT * FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=? AND status IN ('active','planned')").get(normalizedSessionId);
    if (!session) reason = "unknown_cursus_session";
    else {
      maps = assignedMapsForSession(normalizedSessionId);
      if (maps.length === 0) reason = "no_map_assignment";
    }
  }

  if (maps.length === 1) {
    console.info("campus_map_resolution", { userId, cursusSessionId: normalizedSessionId, mode: "single", eligibleMaps: 1, resolvedMapId: maps[0].id });
    return { mode: "single", fallbackUsed: false, map: safeMap(maps[0]), internalMap: maps[0], assignment: maps[0] };
  }
  if (maps.length > 1) {
    console.info("campus_map_resolution", { userId, cursusSessionId: normalizedSessionId, mode: "selection", eligibleMaps: maps.length });
    return { mode: "selection", fallbackUsed: false, maps: maps.map(safeMap), internalMaps: maps };
  }

  const fallback = findDefaultMap();
  if (!fallback || !isUsableMap(fallback)) {
    console.error("campus_map_resolution_failed", { userId, cursusSessionId: normalizedSessionId, reason: reason || "no_map_assignment" });
    return { mode: "error", fallbackUsed: true, reason: "default_map_missing" };
  }
  console.info("campus_map_resolution", { userId, cursusSessionId: normalizedSessionId, mode: "default", fallbackReason: reason, resolvedMapId: fallback.id });
  return { mode: "default", fallbackUsed: true, reason, map: safeMap(fallback), internalMap: fallback, assignment: null };
}
function resolveMapForSession(sessionId) {
  const resolution = resolveAuthenticatedMaps({ cursusSessionId: sessionId });
  if (resolution.mode === "single" || resolution.mode === "default") return { map: resolution.internalMap, assignment: resolution.assignment };
  return { map: null, assignment: null, resolution };
}
function validateSelectedMap({ cursusSessionId, mapId, userId = "" }) {
  const maps = assignedMapsForSession(cursusSessionId);
  const selected = maps.find((map) => String(map.id) === String(mapId));
  if (!selected) {
    console.warn("campus_map_selection_rejected", { userId, cursusSessionId: String(cursusSessionId || ""), mapId: String(mapId || "") });
    const error = new Error("MAP_SELECTION_NO_LONGER_AVAILABLE");
    error.status = 409;
    throw error;
  }
  return selected;
}
function deleteMap(mapId, { adminUserId = null } = {}) {
  const map = db.prepare("SELECT * FROM maps WHERE id=? AND deleted_at IS NULL").get(mapId);
  if (!map) return { error: "MAP_NOT_FOUND" };
  const activeDefault = findDefaultMap();
  const isEffectiveDefault = activeDefault && Number(activeDefault.id) === Number(map.id);
  const replacementDefault = db.prepare("SELECT * FROM maps WHERE id<>? AND status='active' AND deleted_at IS NULL ORDER BY is_default DESC, priority ASC, id ASC LIMIT 1").get(map.id);
  if (isEffectiveDefault && !replacementDefault) return { error: "DEFAULT_MAP_REQUIRED" };
  const assignmentCount = db.prepare("SELECT COUNT(*) count FROM campus_map_cursus_sessions WHERE campus_map_id=? AND status='active' AND deleted_at IS NULL").get(map.id).count;
  const transaction = db.transaction(() => {
    db.prepare("UPDATE campus_map_cursus_sessions SET status='archived', deleted_at=CURRENT_TIMESTAMP, updated_by_user_id=?, updated_at=CURRENT_TIMESTAMP WHERE campus_map_id=? AND status='active' AND deleted_at IS NULL").run(adminUserId, map.id);
    db.prepare("UPDATE maps SET status='archived', is_default=0, deleted_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(map.id);
    if (isEffectiveDefault && replacementDefault) {
      db.prepare("UPDATE maps SET is_default=0").run();
      db.prepare("UPDATE maps SET is_default=1, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(replacementDefault.id);
      db.prepare("INSERT INTO settings (key, value, type, category) VALUES ('START_ROOM_URL', ?, 'string', 'maps') ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(effectiveMapPlayPath(replacementDefault));
    }
  });
  transaction();
  audit(adminUserId, "DELETE", "map", map.id, { mapName: map.name, isDefault: Boolean(map.is_default), assignmentsRemoved: assignmentCount });
  return { deleted: true, mapId: String(map.id), assignmentsRemoved: assignmentCount, wasDefault: Boolean(map.is_default) };
}
function requireAdminApiToken(req, res, next) {
  const expected = process.env.VC_ADMIN_API_TOKEN || process.env.ADMIN_API_TOKEN;
  if (!expected) return next();
  const provided = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return provided === expected ? next() : res.sendStatus(403);
}
function navLink(req, href, label, icon) {
  const active = req.path === href || (href !== "/" && req.path.startsWith(`${href}/`));
  return `<a class="nav-link${active ? " active" : ""}" href="${href}" title="${h(label)}"${active ? ` aria-current="page"` : ""}><span aria-hidden="true">${icon}</span><span class="nav-label">${label}</span></a>`;
}
function page(req, title, content) {
  const admin = req.admin;
  const flash = takeFlash(req);
  const navigation = admin ? `<aside class="sidebar" id="admin-navigation" aria-label="Admin navigation" tabindex="-1">
    <div class="sidebar-header"><a href="/" class="brand"><img src="/public/1122-logo.png" alt=""><span class="brand-label">1122 Virtual Campus<small>Admin Space</small></span></a><button class="icon-button sidebar-collapse" type="button" data-sidebar-collapse aria-controls="admin-navigation" aria-expanded="true" aria-label="Collapse sidebar" title="Collapse sidebar"><span aria-hidden="true">‹</span></button><button class="icon-button sidebar-close" type="button" data-nav-close aria-label="Close navigation">×</button></div>
    <nav aria-label="Primary"><div class="nav-group"><p class="nav-group-label">Overview</p>${navLink(req, "/", "Dashboard", "◫")}${navLink(req, "/admin/dashboard", "Insights", "▣")}${navLink(req, "/admin/analytics", "Decision intel", "◬")}${navLink(req, "/admin/live", "Live campus", "●")}</div><div class="nav-group"><p class="nav-group-label">People & activity</p>${navLink(req, "/admin/users", "Users", "◎")}${navLink(req, "/admin/tags", "Tags", "#")}${navLink(req, "/admin/attendance", "Attendance", "◷")}${navLink(req, "/admin/interactions", "Interactions", "⇄")}${navLink(req, "/admin/reports", "Reports", "▤")}${navLink(req, "/admin/audit", "Analytics audit", "≡")}${navLink(req, "/campus-users", "Campus users", "◎")}${navLink(req, "/admin-users", "Admin users", "♙")}</div><div class="nav-group"><p class="nav-group-label">Campus configuration</p>${navLink(req, "/maps", "Maps", "◇")}${navLink(req, "/gateway", "1122 Gateway", "↗")}${navLink(req, "/oauth", "Intranet OAuth", "↗")}${navLink(req, "/admin/settings", "Analytics settings", "⚙")}${navLink(req, "/settings", "Campus settings", "⚙")}${navLink(req, "/audit-logs", "Local audit", "⋯")}</div></nav>
    <div class="sidebar-user"><div class="sidebar-user-copy"><strong>${h(admin.full_name)}</strong><small>${h(admin.role)}</small></div><form method="post" action="/logout">${csrf(req)}<button class="link-button"><span class="logout-icon" aria-hidden="true">↪</span><span class="logout-label">Log out</span></button></form></div>
  </aside>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · 1122 Virtual Campus Admin</title><meta name="description" content="1122 Virtual Campus Admin"><link rel="icon" href="/public/favicon.png"><link rel="stylesheet" href="/public/admin.css"><link rel="stylesheet" href="/public/attendance.css"><script defer src="/public/admin.js"></script></head><body class="${admin ? "admin-shell" : "login-shell"}"><a class="skip-link" href="#main-content">Skip to main content</a>${navigation}${admin ? `<button class="nav-backdrop" type="button" data-nav-close aria-label="Close navigation" tabindex="-1"></button>` : ""}<main id="main-content" class="${admin ? "main" : "login-main"}">${admin ? `<header class="topbar"><button class="icon-button nav-trigger" type="button" data-nav-open aria-controls="admin-navigation" aria-expanded="false" aria-label="Open navigation"><span aria-hidden="true">☰</span></button><div class="page-heading"><p class="eyebrow">1122 ADMIN SPACE</p><h1>${h(title)}</h1></div><a class="visit" href="${h(process.env.CAMPUS_URL || "https://play.1122.localhost")}" target="_blank" rel="noreferrer">Open campus <span aria-hidden="true">↗</span><span class="sr-only"> in a new tab</span></a></header><div class="page-content">` : ""}${flash ? `<div class="flash ${h(flash.type)}" role="${flash.type === "error" ? "alert" : "status"}">${h(flash.message)}</div>` : ""}${content}${admin ? `</div>` : ""}</main></body></html>`;
}
function auditAndRedirect(req, action, entityType, entityId, message, redirect) {
  audit(req.admin.id, action, entityType, entityId);
  flash(req, "success", message);
  return redirect;
}

app.get("/health", (_req, res) => res.json({ status: "ok", service: "1122-admin-space" }));

app.get("/login", (req, res) => {
  if (req.session.admin) return res.redirect("/");
  res.send(page(req, "Admin login", `<section class="login-card"><img class="login-logo" src="/public/1122-logo.png" alt="1122"><p class="eyebrow">SECURE ADMINISTRATION</p><h1>1122 Virtual Campus Admin</h1><p class="muted">Sign in with your internal administrator credentials.</p><form method="post" action="/login" class="stack">${csrf(req)}<input type="hidden" name="next" value="${h(req.query.next || "/")}"><label>Email<input type="email" name="email" autocomplete="username" required autofocus></label><label>Password<input type="password" name="password" autocomplete="current-password" required></label><button class="primary" type="submit">Sign in to Admin Space</button></form><p class="login-note">Admin authentication is separate from 1122 Intranet.</p></section>`));
});
app.post("/login", verifyCsrf, (req, res) => {
  const user = db.prepare("SELECT * FROM admin_users WHERE email = ?").get(String(req.body.email || "").trim().toLowerCase());
  if (!user || user.status !== "active" || !bcrypt.compareSync(String(req.body.password || ""), user.password_hash)) {
    audit(user?.id, "LOGIN_FAILED", "admin_user", user?.id, { email: req.body.email, ip: req.ip });
    flash(req, "error", "Invalid email or password.");
    return res.redirect("/login");
  }
  req.session.regenerate((error) => {
    if (error) return res.status(500).send("Unable to create session");
    req.session.admin = { id: user.id };
    req.session.csrf = crypto.randomBytes(24).toString("hex");
    db.prepare("UPDATE admin_users SET last_login_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(user.id);
    audit(user.id, "LOGIN", "admin_user", user.id, { ip: req.ip });
    res.redirect(String(req.body.next || "/").startsWith("/") ? req.body.next : "/");
  });
});
app.post("/logout", requireAuth, verifyCsrf, (req, res) => {
  audit(req.admin.id, "LOGOUT", "admin_user", req.admin.id);
  req.session.destroy(() => res.redirect("/login"));
});

app.get("/change-password", requireAuth, (req, res) => {
  res.send(page(req, "Change password", `<div class="page-modal-layer" data-page-modal><section class="page-modal" role="dialog" aria-modal="true" aria-labelledby="change-password-title" aria-describedby="change-password-description"><div class="page-modal-header"><div><p class="eyebrow">ACCOUNT SECURITY</p><h2 id="change-password-title">Set a new administrator password</h2></div><span class="security-icon" aria-hidden="true">●</span></div><div class="page-modal-body"><p id="change-password-description" class="muted">The seeded password is temporary. Choose a unique password with at least 12 characters before continuing to the admin application.</p><form method="post" action="/change-password" class="stack form-spaced">${csrf(req)}<label>Current password<input type="password" name="current_password" autocomplete="current-password" required autofocus></label><label>New password<input type="password" name="new_password" autocomplete="new-password" minlength="12" required><small class="field-help">Use at least 12 characters.</small></label><label>Confirm new password<input type="password" name="confirm_password" autocomplete="new-password" minlength="12" required></label><div class="page-modal-actions"><button class="primary">Update password and continue</button></div></form></div></section></div>`));
});
app.post("/change-password", requireAuth, verifyCsrf, (req, res) => {
  const user = db.prepare("SELECT password_hash FROM admin_users WHERE id=?").get(req.admin.id);
  if (!bcrypt.compareSync(String(req.body.current_password || ""), user.password_hash) || req.body.new_password !== req.body.confirm_password || String(req.body.new_password || "").length < 12) {
    flash(req, "error", "Check the current password and make sure the new passwords match."); return res.redirect("/change-password");
  }
  db.prepare("UPDATE admin_users SET password_hash=?, must_change_password=0, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(bcrypt.hashSync(req.body.new_password, 12), req.admin.id);
  audit(req.admin.id, "CHANGE_PASSWORD", "admin_user", req.admin.id); flash(req, "success", "Password updated."); res.redirect("/");
});

app.use((req, res, next) => (req.path.startsWith("/internal/") || req.path.startsWith("/api/")) ? next() : requireAuth(req, res, next));

app.get("/", (req, res) => {
  const counts = {
    users: db.prepare("SELECT COUNT(*) count FROM campus_users").get().count,
    activeUsers: db.prepare("SELECT COUNT(*) count FROM campus_users WHERE status = 'active'").get().count,
    maps: db.prepare("SELECT COUNT(*) count FROM maps WHERE status = 'active'").get().count,
    admins: db.prepare("SELECT COUNT(*) count FROM admin_users WHERE status = 'active'").get().count
  };
  const oauth = getOAuthConfig() || {};
  const recent = db.prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 8").all();
  res.send(page(req, "Dashboard", `<section class="stats"><article><small>Campus users</small><strong>${counts.users}</strong><span>${counts.activeUsers} active</span></article><article><small>Active maps</small><strong>${counts.maps}</strong><span>managed maps</span></article><article><small>Administrators</small><strong>${counts.admins}</strong><span>active accounts</span></article><article><small>Intranet OAuth</small><strong>${oauth.enabled ? "Enabled" : "Off"}</strong><span>${oauth.enabled ? "client login protected" : "configuration required"}</span></article></section><section class="grid two"><article class="card"><h2>Campus status</h2><div class="status-row"><span>Admin service</span><span class="status-dot">Operational</span></div><div class="status-row"><span>OAuth client</span>${badge(oauth.enabled ? "active" : "inactive")}</div><div class="status-row"><span>Public domain</span><code>${h(oauth.public_domain || "Not configured")}</code></div></article><article class="card"><h2>Recent activity</h2>${recent.length ? recent.map((item) => `<div class="activity"><strong>${h(item.action)}</strong><span>${h(item.entity_type)} · ${h(item.created_at)}</span></div>`).join("") : `<p class="muted">No activity yet.</p>`}</article></section>`));
});

app.get("/admin", (_req, res) => res.redirect("/admin/dashboard"));
app.get("/admin/dashboard", requireRoles("CAMPUS_ADMIN", "USER_MANAGER", "CONFIG_MANAGER"), async (req, res) => {
  try {
    const [summary, liveUsers, interactions] = await Promise.all([
      campusApi("/dashboard/summary"),
      campusApi("/live-users"),
      campusApi("/interactions", { headers: {}, method: "GET" }),
    ]);
    const liveItems = liveUsers?.items || [];
    const interactionItems = interactions?.items || [];
    res.send(page(req, "Campus insights", `<section class="stats">
      <article><small>Active users</small><strong>${fmtNumber(summary.activeUsers)}</strong><span>connected now</span></article>
      <article><small>Active sessions</small><strong>${fmtNumber(summary.activeSessions)}</strong><span>open browser sessions</span></article>
      <article><small>Users today</small><strong>${fmtNumber(summary.usersToday)}</strong><span>unique people today</span></article>
      <article><small>Attendance hours</small><strong>${fmtNumber(summary.totalAttendanceHours)}</strong><span>captured today</span></article>
      <article><small>Average session</small><strong>${fmtNumber(summary.averageSessionMinutes)}</strong><span>minutes</span></article>
      <article><small>Staff online</small><strong>${fmtNumber(summary.staffOnline)}</strong><span>with live badge</span></article>
      <article><small>Sessions today</small><strong>${fmtNumber(summary.sessionsToday)}</strong><span>total joins</span></article>
      <article><small>Interactions</small><strong>${fmtNumber(interactionItems.length)}</strong><span>recent captured events</span></article>
    </section>
    <section class="grid two">
      <article class="card">
        <h2>Top rooms</h2>
        ${(summary.topRooms || []).length ? summary.topRooms.map((room) => `<div class="status-row"><span><strong>${h(room.roomId)}</strong><br><small>${h(room.world)}</small></span><span>${fmtDuration(room.durationSeconds)} · ${fmtNumber(room.sessions)} sessions</span></div>`).join("") : `<p class="muted">No attendance data yet.</p>`}
      </article>
      <article class="card">
        <h2>Top interactions</h2>
        ${(summary.topInteractions || []).length ? summary.topInteractions.map((item) => `<div class="status-row"><span>${h(item.eventType)}</span><strong>${fmtNumber(item.count)}</strong></div>`).join("") : `<p class="muted">No interactions captured yet.</p>`}
      </article>
    </section>
    <section class="grid two">
      <article class="card">
        <h2>Live campus snapshot</h2>
        ${liveItems.length ? liveItems.slice(0, 8).map((session) => `<div class="activity"><strong>${h(session.displayName)}</strong><span>${tagPills(session.tags)} · ${h(session.world)} / ${h(session.roomName || session.roomId)} · ${fmtDuration(session.currentDurationSeconds)}</span></div>`).join("") : `<p class="muted">Nobody is currently connected.</p>`}
      </article>
      <article class="card">
        <h2>Recent captured signals</h2>
        ${interactionItems.length ? interactionItems.slice(0, 8).map((event) => `<div class="activity"><strong>${h(event.eventType)}</strong><span>${h(event.actorDisplayName || event.actorUserUuid || "system")} · ${fmtDate(event.occurredAt)}</span></div>`).join("") : `<p class="muted">No recent events.</p>`}
      </article>
    </section>`));
  } catch (error) {
    res.send(page(req, "Campus insights", adminApiError(error)));
  }
});

app.get("/admin/live", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const data = await campusApi("/live-users");
    const items = data?.items || [];
    res.send(page(req, "Live campus", `<section class="card">
      <div class="section-heading"><div><h2>Connected users</h2><p>Live pusher sessions across the virtual campus.</p></div><span class="badge active">${fmtNumber(items.length)} sessions</span></div>
      <div class="table-wrap"><table><thead><tr><th>User</th><th>Tags</th><th>Room</th><th>Session</th><th>AV</th><th>Last seen</th><th>Action</th></tr></thead><tbody>
      ${items.map((session) => `<tr>
        <td><strong>${h(session.displayName)}</strong><small>${h(session.email || session.userUuid)}</small></td>
        <td>${tagPills(session.tags)}</td>
        <td><strong>${h(session.roomName || session.roomId)}</strong><small>${h(session.world)}</small></td>
        <td>${fmtDuration(session.currentDurationSeconds)}</td>
        <td>${session.cameraState ? "Camera on" : "Camera off"} · ${session.microphoneState ? "Mic on" : "Mic off"}</td>
        <td>${fmtDate(session.lastSeenAt)}</td>
        <td class="actions">
          <a href="/admin/users/${encodeURIComponent(session.userUuid)}">View</a>
          ${session.tags.includes("staff") ? `<form method="post" action="/admin/users/${encodeURIComponent(session.userUuid)}/tags/staff/delete" class="inline">${csrf(req)}<button>Remove staff</button></form>` : `<form method="post" action="/admin/users/${encodeURIComponent(session.userUuid)}/tags" class="inline">${csrf(req)}<input type="hidden" name="tag" value="staff"><button>Assign staff</button></form>`}
        </td>
      </tr>`).join("") || `<tr><td colspan="7" class="empty">No live users right now.</td></tr>`}
      </tbody></table></div>
    </section>`));
  } catch (error) {
    res.send(page(req, "Live campus", adminApiError(error)));
  }
});

app.get("/admin/users", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const search = String(req.query.search || "").trim();
    const tag = String(req.query.tag || "").trim();
    const onlineOnly = req.query.onlineOnly === "true" ? "true" : "";
    const staffOnly = req.query.staffOnly === "true" ? "true" : "";
    const [data, tagData] = await Promise.all([
      campusApi(`/users${queryString({ search, tag, onlineOnly, staffOnly })}`),
      campusApi("/tags")
    ]);
    const items = data?.items || [];
    const tagItems = tagData?.items || [];
    const tagDefinitions = normalizeTagDefinitions(tagItems);
    res.send(page(req, "Campus users", `<section class="card">
      <form class="filters">
        <input name="search" value="${h(search)}" placeholder="Search name, email, uuid">
        <select name="tag"><option value="">All tags</option>${tagSelectOptions(tagItems, tag)}</select>
        <label class="check"><input type="checkbox" name="onlineOnly" value="true"${onlineOnly ? " checked" : ""}> Online only</label>
        <label class="check"><input type="checkbox" name="staffOnly" value="true"${staffOnly ? " checked" : ""}> Staff only</label>
        <button>Filter</button>
      </form>
      <div class="table-wrap"><table><thead><tr><th>User</th><th>Tags</th><th>Last room</th><th>Seen</th><th>Action</th></tr></thead><tbody>
      ${items.map((user) => `<tr>
        <td><strong>${h(user.displayName)}</strong><small>${h(user.email || user.userUuid)}</small></td>
        <td>${tagPills(user.tags || [], tagDefinitions)}<form method="post" action="/admin/users/${encodeURIComponent(user.userUuid)}/tags" class="inline inline-tag-form">${csrf(req)}<select name="tag" required><option value="">Assign tag</option>${tagSelectOptions(tagItems)}</select><button>Add</button></form></td>
        <td><strong>${h(user.lastRoomId || "—")}</strong><small>${h(user.lastWorld || "—")}</small></td>
        <td>${fmtDate(user.lastSeenAt)}</td>
        <td><a href="/admin/users/${encodeURIComponent(user.userUuid)}">View profile</a></td>
      </tr>`).join("") || `<tr><td colspan="5" class="empty">No analytics users found yet.</td></tr>`}
      </tbody></table></div>
    </section>`));
  } catch (error) {
    res.send(page(req, "Campus users", adminApiError(error)));
  }
});

app.get("/admin/users/:userUuid", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const [data, userTagsData, tagData] = await Promise.all([
      campusApi(`/users/${encodeURIComponent(req.params.userUuid)}`),
      campusApi(`/users/${encodeURIComponent(req.params.userUuid)}/tags`),
      campusApi("/tags")
    ]);
    const user = data.user;
    const sessions = data.recentSessions || [];
    const interactions = data.recentInteractions || [];
    const tags = userTagsData?.adminTags || data.tags || [];
    const effectiveTags = userTagsData?.effectiveTags || tags;
    const tagItems = tagData?.items || [];
    const tagDefinitions = normalizeTagDefinitions(tagItems);
    res.send(page(req, `User · ${user.displayName}`, `<section class="grid two">
      <article class="card">
        <h2>${h(user.displayName)}</h2>
        <div class="status-row"><span>UUID</span><code>${h(user.userUuid)}</code></div>
        <div class="status-row"><span>Email</span><span>${h(user.email || "—")}</span></div>
        <div class="status-row"><span>Assigned tags</span><span>${tagPills(tags, tagDefinitions)}</span></div>
        <div class="status-row"><span>Effective tags</span><span>${tagPills(effectiveTags, tagDefinitions)}</span></div>
        <div class="status-row"><span>Last room</span><span>${h(user.lastRoomId || "—")} · ${h(user.lastWorld || "—")}</span></div>
        <div class="status-row"><span>Last seen</span><span>${fmtDate(user.lastSeenAt)}</span></div>
        <div class="section-heading section-heading-spaced"><div><h2>Assigned Tags</h2><p class="muted">Visual tags update the live map immediately.</p></div></div>
        <form method="post" action="/admin/users/${encodeURIComponent(user.userUuid)}/tags" class="inline inline-tag-form">${csrf(req)}<select name="tag" required><option value="">Assign tag</option>${tagSelectOptions(tagItems)}</select><button>Add tag</button></form>
        ${tags.map((tag) => {
          const definition = tagDefinitions[tag] || { label: tag, visualBadgeEnabled: false };
          const message = definition.visualBadgeEnabled
            ? `Remove ${definition.label} from this user? If the user is online, the live badge will be removed immediately.`
            : `Remove ${definition.label} from this user?`;
          return `<form method="post" action="/admin/users/${encodeURIComponent(user.userUuid)}/tags/${encodeURIComponent(tag)}/delete" class="inline inline-spaced" onsubmit="return confirm('${h(message)}')">${csrf(req)}<button class="danger">Remove ${h(definition.label)}</button></form>`;
        }).join("")}
      </article>
      <article class="card">
        <h2>Recent sessions</h2>
        ${sessions.length ? sessions.map((session) => `<div class="activity"><strong>${h(session.roomName || session.roomId)}</strong><span>${fmtDate(session.startedAt)} · ${fmtDuration(session.durationSeconds)} · ${h(session.joinStatus)}</span></div>`).join("") : `<p class="muted">No sessions yet.</p>`}
      </article>
    </section>
    <section class="card"><h2>Recent interactions</h2>${interactions.length ? interactions.map((event) => `<div class="activity"><strong>${h(event.eventType)}</strong><span>${fmtDate(event.occurredAt)} · ${h(event.roomName || event.roomId || event.world || "system")}</span></div>`).join("") : `<p class="muted">No interactions captured yet.</p>`}</section>`));
  } catch (error) {
    res.send(page(req, "Campus user", adminApiError(error)));
  }
});

app.get("/admin/tags", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const editingSlug = String(req.query.slug || "");
    const search = String(req.query.search || "").trim().toLowerCase();
    const category = String(req.query.category || "").trim();
    const status = String(req.query.status || "").trim();
    const data = await campusApi("/tags");
    const items = data?.items || [];
    const filteredItems = items.filter((tag) => {
      if (search && !`${tag.slug} ${tag.label} ${tag.category} ${tag.description || ""}`.toLowerCase().includes(search)) return false;
      if (category && tag.category !== category) return false;
      if (status === "active" && tag.active === false) return false;
      if (status === "inactive" && tag.active !== false) return false;
      if (status === "visual" && !tag.visualBadgeEnabled) return false;
      return true;
    });
    const editing = items.find((tag) => tag.slug === editingSlug) || null;
    const totalAssignedUsers = items.reduce((sum, tag) => sum + Number(tag.assignedUsersCount || tag.usageCount || 0), 0);
    const visualTags = items.filter((tag) => tag.visualBadgeEnabled).length;
    const inactiveTags = items.filter((tag) => tag.active === false).length;
    const categories = Array.from(new Set(items.map((tag) => tag.category))).sort();
    res.send(page(req, "Tags Management", `<section class="stats">
      <article><small>Total Tags</small><strong>${fmtNumber(items.length)}</strong><span>Predefined and custom</span></article>
      <article><small>Visual Tags</small><strong>${fmtNumber(visualTags)}</strong><span>Displayed on map avatars</span></article>
      <article><small>Assigned Users</small><strong>${fmtNumber(totalAssignedUsers)}</strong><span>Users with at least one tag</span></article>
      <article><small>Inactive Tags</small><strong>${fmtNumber(inactiveTags)}</strong><span>Hidden from assignment</span></article>
    </section>
    <section class="grid two">
      <section class="card">
        <div class="section-heading"><div><h2>Tag Library</h2><p class="muted">Manage predefined and custom tags.</p></div></div>
        <form class="filters">
          <input name="search" value="${h(search)}" placeholder="Search tag, category, description...">
          <select name="category"><option value="">All categories</option>${categories.map((item) => `<option value="${h(item)}"${selected(category, item)}>${h(item)}</option>`).join("")}</select>
          <select name="status">
            <option value="">All statuses</option>
            <option value="active"${selected(status, "active")}>Active</option>
            <option value="inactive"${selected(status, "inactive")}>Inactive</option>
            <option value="visual"${selected(status, "visual")}>Visual badge</option>
          </select>
          <button>Filter</button>
        </form>
        <div class="tag-list">
          ${filteredItems.map((tag) => `<article class="tag-card">
            <div class="tag-main">
              ${tagPreview(tag)}
              <div>
                <strong>${h(tag.label)}</strong>
                <small>${h(tag.slug)} · ${h(tag.category)} · ${tag.system ? "system" : "custom"}</small>
                <p>${h(tag.description || "No description")}</p>
              </div>
            </div>
            <div class="tag-meta">
              <span class="badge ${tag.active ? "active" : "inactive"}">${tag.active ? "Active" : "Inactive"}</span>
              ${tag.visualBadgeEnabled ? `<span class="badge visual">Visual badge</span>` : ""}
              <span class="usage">${fmtNumber(tag.assignedUsersCount || tag.usageCount || 0)} users</span>
            </div>
            <div class="tag-actions">
              <a class="button" href="/admin/tags?slug=${encodeURIComponent(tag.slug)}">Edit</a>
              <a class="button" href="/admin/users${queryString({ tag: tag.slug })}">View users</a>
            </div>
          </article>`).join("") || `<p class="muted">No tags match the current filters.</p>`}
        </div>
      </section>
      <aside class="card">
        <h2>${editing ? `Edit ${h(editing.label)}` : "Create Tag"}</h2>
        <form method="post" action="${editing ? `/admin/tags/${encodeURIComponent(editing.slug)}` : "/admin/tags"}" class="form-grid">
          ${csrf(req)}
          ${editing ? `<input type="hidden" name="_method" value="PATCH">` : ""}
          <label class="span-2">Slug<input name="slug" value="${h(editing?.slug || "")}" ${editing?.system ? "readonly" : ""} required></label>
          <label class="span-2">Label<input name="label" value="${h(editing?.label || "")}" required></label>
          <label class="span-2">Description<textarea name="description">${h(editing?.description || "")}</textarea></label>
          <label>Category<input name="category" value="${h(editing?.category || "")}" required></label>
          <label>Sort order<input name="sortOrder" value="${h(editing?.sortOrder || 0)}" inputmode="numeric"></label>
          <label>Color<input name="color" value="${h(editing?.color || "#1B6EF3")}" required></label>
          <label>Text color<input name="textColor" value="${h(editing?.textColor || "#FFFFFF")}" required></label>
          <label class="check span-2"><input type="checkbox" name="visualBadgeEnabled" value="true"${editing?.visualBadgeEnabled ? " checked" : ""}> Visual badge enabled</label>
          <label class="check span-2"><input type="checkbox" name="active" value="true"${editing ? (editing.active ? " checked" : "") : " checked"}> Active</label>
          <div class="span-2 actions-row">
            <button class="primary">${editing ? "Save Tag" : "Create Tag"}</button>
          </div>
        </form>
        ${editing && !editing.system ? `<form method="post" action="/admin/tags/${encodeURIComponent(editing.slug)}/delete" class="inline inline-spaced">${csrf(req)}<button class="danger">Deactivate</button></form>` : ""}
        <h2 class="section-title-spaced">Live Badge Preview</h2>
        <div class="player-preview"><div class="avatar-circle">A</div>${tagPreview(editing || { label: "STAFF", color: "#1B6EF3", textColor: "#FFFFFF" })}</div>
        <p class="muted">Tags marked as visual badges can appear above the player avatar in the live map. Staff is enabled by default.</p>
      </aside>
    </section>`));
  } catch (error) {
    res.send(page(req, "Tags Management", adminApiError(error)));
  }
});

app.post("/admin/tags", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    await campusApi("/tags", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-user": String(req.admin.id) },
      body: JSON.stringify({
        slug: String(req.body.slug || "").trim().toLowerCase(),
        label: String(req.body.label || "").trim(),
        description: String(req.body.description || "").trim(),
        category: String(req.body.category || "").trim(),
        color: String(req.body.color || "").trim(),
        textColor: String(req.body.textColor || "").trim(),
        visualBadgeEnabled: req.body.visualBadgeEnabled === "true",
        active: req.body.active === "true",
        system: false,
        sortOrder: Number(req.body.sortOrder || 0)
      })
    });
    flash(req, "success", "Tag created.");
    res.redirect("/admin/tags");
  } catch (error) {
    flash(req, "error", campusApiMessage(error));
    res.redirect("/admin/tags");
  }
});

app.post("/admin/tags/:slug", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    await campusApi(`/tags/${encodeURIComponent(req.params.slug)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-admin-user": String(req.admin.id) },
      body: JSON.stringify({
        label: String(req.body.label || "").trim(),
        description: String(req.body.description || "").trim(),
        category: String(req.body.category || "").trim(),
        color: String(req.body.color || "").trim(),
        textColor: String(req.body.textColor || "").trim(),
        visualBadgeEnabled: req.body.visualBadgeEnabled === "true",
        active: req.body.active === "true",
        sortOrder: Number(req.body.sortOrder || 0)
      })
    });
    flash(req, "success", "Tag updated.");
  } catch (error) {
    flash(req, "error", campusApiMessage(error));
  }
  res.redirect(`/admin/tags?slug=${encodeURIComponent(req.params.slug)}`);
});

app.post("/admin/tags/:slug/delete", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    await campusApi(`/tags/${encodeURIComponent(req.params.slug)}`, {
      method: "DELETE",
      headers: { "x-admin-user": String(req.admin.id) }
    });
    flash(req, "success", "Tag deactivated.");
  } catch (error) {
    flash(req, "error", campusApiMessage(error));
  }
  res.redirect("/admin/tags");
});

app.post("/admin/users/:userUuid/tags", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    await campusApi(`/users/${encodeURIComponent(req.params.userUuid)}/tags`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-user": String(req.admin.id) },
      body: JSON.stringify({ tag: String(req.body.tag || "").trim() })
    });
    flash(req, "success", "User tag assigned.");
  } catch (error) {
    flash(req, "error", campusApiMessage(error));
  }
  res.redirect(req.get("referer") || `/admin/users/${encodeURIComponent(req.params.userUuid)}`);
});

app.post("/admin/users/:userUuid/tags/:tag/delete", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    await campusApi(`/users/${encodeURIComponent(req.params.userUuid)}/tags/${encodeURIComponent(req.params.tag)}`, {
      method: "DELETE",
      headers: { "x-admin-user": String(req.admin.id) }
    });
    flash(req, "success", "User tag removed.");
  } catch (error) {
    flash(req, "error", campusApiMessage(error));
  }
  res.redirect(req.get("referer") || `/admin/users/${encodeURIComponent(req.params.userUuid)}`);
});

app.get("/admin/analytics", requireRoles("CAMPUS_ADMIN", "USER_MANAGER", "CONFIG_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const overview = envelopeData(await campusApi(`/analytics/overview${queryString(filters)}`));
    const kpis = overview.kpis || {};
    res.send(page(req, "Decision Intelligence", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters)}
      ${overview.dataQuality?.attendanceRateUsesAssignedRoster === false ? `<article class="data-warning"><strong>Assigned roster required</strong><span>Attendance-rate KPIs are withheld until Gateway roster sync is available. Connected-user metrics below still use campus analytics data.</span></article>` : ""}
      <section class="attendance-metrics decision-metrics">
        ${kpiCard("Active learners", fmtNumber(kpis.activeLearnersNow), "online now")}
        ${kpiCard("Staff and mentors", fmtNumber(kpis.activeStaffAndMentorsNow), "online now")}
        ${kpiCard("Unique learners", fmtNumber(kpis.uniqueLearnersToday), "selected period")}
        ${kpiCard("Attendance rate", kpis.attendanceRateToday == null ? "Roster needed" : percent(kpis.attendanceRateToday), "assigned learners")}
        ${kpiCard("Median hours", fmtNumber(kpis.medianConnectedHours), "per learner")}
        ${kpiCard("Failed joins", percent(kpis.failedJoinRate), "technical quality")}
        ${kpiCard("Interactions", fmtNumber(kpis.totalInteractions), "captured events")}
        ${kpiCard("Peer participation", percent(kpis.peerInteractionParticipationRate), "interactors / users")}
      </section>
      <section class="grid two">
        <article class="card"><h2>Attendance trend</h2>${miniBars(overview.attendanceTrend || [], "connectedHours", "date")}</article>
        <article class="card"><h2>Engagement health</h2>${Object.entries(overview.engagementHealthDistribution || {}).map(([level, count]) => `<div class="status-row"><span>${riskBadge(level)}</span><strong>${fmtNumber(count)}</strong></div>`).join("") || `<p class="muted">No risk snapshots yet.</p>`}</article>
      </section>
      <section class="card"><div class="section-heading"><div><h2>Requires attention</h2><p>Rule-based findings generated from current filters.</p></div><a class="button" href="/admin/analytics/learners${queryString(filters)}">Open learner risk</a></div><div class="insight-grid">${insightCards(overview.requiresAttention || [])}</div></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Decision Intelligence", adminApiError(error)));
  }
});

app.get("/admin/analytics/attendance", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const [trendEnvelope, matrixEnvelope, hourlyEnvelope] = await Promise.all([
      campusApi(`/analytics/attendance/trend${queryString(filters)}`),
      campusApi(`/analytics/attendance/matrix${queryString({ ...filters, limit: 200 })}`),
      campusApi(`/analytics/attendance/hourly${queryString(filters)}`)
    ]);
    const trend = envelopeData(trendEnvelope).points || [];
    const matrix = envelopeData(matrixEnvelope).rows || [];
    const hourly = envelopeData(hourlyEnvelope).points || [];
    res.send(page(req, "Attendance and Engagement", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/attendance")}
      <section class="grid two">
        <article class="card"><h2>Daily connected hours</h2>${miniBars(trend, "connectedHours", "date")}</article>
        <article class="card"><h2>Hour-of-day activity</h2>${miniBars(hourly, "uniqueUsers", "bucketStart")}</article>
      </section>
      <section class="card"><div class="section-heading"><div><h2>Learner attendance matrix</h2><p>Rows are learner-day aggregates. Use search and date filters to narrow the matrix.</p></div></div><div class="table-wrap"><table><thead><tr><th>Learner</th><th>Date</th><th>Hours</th><th>Sessions</th><th>Maps</th><th>State</th></tr></thead><tbody>
        ${matrix.map((row) => `<tr><td><a href="/admin/analytics/learners/${encodeURIComponent(row.userUuid)}${queryString(filters)}">${h(row.userUuid)}</a></td><td>${h(row.date)}</td><td>${fmtNumber(row.connectedHours)}</td><td>${fmtNumber(row.sessions)}</td><td>${fmtNumber(row.mapCount)}</td><td>${badge(row.state)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No learner-day aggregate rows yet. Run analytics backfill first.</td></tr>`}
      </tbody></table></div></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Attendance and Engagement", adminApiError(error)));
  }
});

app.get("/admin/analytics/learners", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const learners = envelopeData(await campusApi(`/analytics/learners${queryString({ ...filters, limit: 200 })}`)).items || [];
    const insights = envelopeData(await campusApi(`/analytics/insights${queryString(filters)}`)).items || [];
    res.send(page(req, "Learner Risk", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/learners")}
      <section class="grid two"><article class="card"><h2>Intervention signals</h2><div class="insight-grid">${insightCards(insights)}</div></article><article class="card"><h2>Risk model</h2><p class="muted">Explainable rules use inactivity, attendance target, decline, isolation, short sessions and connection instability. Scores indicate follow-up priority, not academic status.</p></article></section>
      <section class="card"><div class="table-wrap"><table><thead><tr><th>Learner</th><th>Date</th><th>Hours</th><th>Peer count</th><th>Failed joins</th><th>Risk</th><th>Reasons</th></tr></thead><tbody>
        ${learners.map((row) => `<tr><td><a href="/admin/analytics/learners/${encodeURIComponent(row.userUuid)}${queryString(filters)}">${h(row.userUuid)}</a></td><td>${h(row.attendanceDate)}</td><td>${fmtNumber(row.connectedHours)}</td><td>${fmtNumber(row.uniquePeerCount)}</td><td>${fmtNumber(row.failedJoinCount)}</td><td>${riskBadge(row.risk?.riskLevel)}</td><td><code>${h(Object.keys(row.risk?.riskFactors || {}).join(", ") || "—")}</code></td></tr>`).join("") || `<tr><td colspan="7" class="empty">No learner engagement rows yet.</td></tr>`}
      </tbody></table></div></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Learner Risk", adminApiError(error)));
  }
});

app.get("/admin/analytics/learners/:userUuid", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const profile = envelopeData(await campusApi(`/analytics/learners/${encodeURIComponent(req.params.userUuid)}${queryString(filters)}`));
    const risk = profile.currentRisk || {};
    res.send(page(req, `Learner · ${req.params.userUuid}`, `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      <section class="card"><div class="section-heading"><div><h2>${h(profile.user?.displayName || profile.user?.username || req.params.userUuid)}</h2><p>${h(profile.user?.email || req.params.userUuid)}</p></div>${riskBadge(risk.riskLevel)}</div><pre class="json-cell env-export">${h(fmtJson(risk.riskFactors || {}))}</pre></section>
      <section class="grid two"><article class="card"><h2>Daily hours</h2>${miniBars(profile.dailyEngagement || [], "connectedSeconds", "attendanceDate")}</article><article class="card"><h2>Interventions</h2>${(profile.interventions || []).map((item) => `<div class="status-row"><span>${h(item.interventionType)}</span><strong>${h(item.status)}</strong></div>`).join("") || `<p class="muted">No interventions.</p>`}</article></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Learner profile", adminApiError(error)));
  }
});

app.get("/admin/analytics/cursus-sessions", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const items = envelopeData(await campusApi(`/analytics/cursus-sessions${queryString(filters)}`)).items || [];
    res.send(page(req, "Cursus Performance", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/cursus-sessions")}
      <section class="card"><div class="table-wrap"><table><thead><tr><th>Cursus session</th><th>Active learners</th><th>Hours</th><th>Hours / learner</th><th>Interactions / hour</th><th>Active now</th></tr></thead><tbody>
        ${items.map((item) => `<tr><td><a href="/admin/analytics/cursus-sessions/${encodeURIComponent(item.cursusSessionId || "0")}${queryString(filters)}">${h(item.cursusSessionName || item.cursusSessionId || "Unassigned")}</a><small>${h(item.cursusName || "")}</small></td><td>${fmtNumber(item.uniqueAttendees)}</td><td>${fmtNumber(item.connectedHours)}</td><td>${fmtNumber(item.connectedHoursPerLearner)}</td><td>${fmtNumber(item.interactionsPerLearnerHour)}</td><td>${fmtNumber(item.activeUsersNow)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">No cursus-session data.</td></tr>`}
      </tbody></table></div></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Cursus Performance", adminApiError(error)));
  }
});

app.get("/admin/analytics/maps", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const items = envelopeData(await campusApi(`/analytics/maps${queryString(filters)}`)).items || [];
    res.send(page(req, "Map Utilization", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/maps")}
      <section class="card"><div class="table-wrap"><table><thead><tr><th>Map</th><th>Active now</th><th>Unique users</th><th>Hours</th><th>Sessions</th><th>Interaction density</th><th>Avg stay</th></tr></thead><tbody>
        ${items.map((item) => `<tr><td><a href="/admin/analytics/maps/${encodeURIComponent(item.campusMapId || 0)}${queryString(filters)}">${h(item.mapName || item.mapSlug || item.campusMapId || "Unassigned")}</a></td><td>${fmtNumber(item.activeUsersNow)}</td><td>${fmtNumber(item.uniqueAttendees)}</td><td>${fmtNumber(item.connectedHours)}</td><td>${fmtNumber(item.sessionCount)}</td><td>${fmtNumber(item.interactionsPerLearnerHour)}</td><td>${fmtNumber(item.averageStayHours)}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No map data.</td></tr>`}
      </tbody></table></div></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Map Utilization", adminApiError(error)));
  }
});

app.get("/admin/analytics/interactions", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const [health, network] = await Promise.all([
      campusApi(`/analytics/interactions${queryString(filters)}`),
      campusApi(`/analytics/interactions/network${queryString({ ...filters, limit: 200 })}`)
    ]);
    const data = envelopeData(health);
    const graph = envelopeData(network);
    res.send(page(req, "Community Health", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/interactions")}
      <section class="attendance-metrics decision-metrics">${kpiCard("Interactions", fmtNumber(data.totalInteractions), "total events")}${kpiCard("Participation", percent(data.participationRate), "interactors / users")}${kpiCard("Network nodes", fmtNumber((graph.nodes || []).length), "aggregated users")}${kpiCard("Network edges", fmtNumber((graph.edges || []).length), "peer links")}</section>
      <section class="grid two"><article class="card"><h2>Timeline</h2>${(data.timeline || []).map((item) => `<div class="status-row"><span>${h(item.eventType)}</span><strong>${fmtNumber(item.count)}</strong></div>`).join("") || `<p class="muted">No interactions.</p>`}</article><article class="card"><h2>Network privacy</h2><p class="muted">Graph labels avoid email addresses and use aggregated edges only.</p></article></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Community Health", adminApiError(error)));
  }
});

app.get("/admin/analytics/platform", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = decisionQuery(req);
  try {
    const [quality, coverage] = await Promise.all([
      campusApi(`/analytics/connection-quality${queryString(filters)}`),
      campusApi(`/analytics/staff-coverage${queryString(filters)}`)
    ]);
    const qualityData = envelopeData(quality);
    const coverageData = envelopeData(coverage);
    res.send(page(req, "Platform Quality", `<section class="decision-dashboard">
      ${analyticsTabs(req, filters)}
      ${analyticsFilterForm(filters, "/admin/analytics/platform")}
      <section class="attendance-metrics decision-metrics">${kpiCard("Join success", percent(qualityData.joinSuccessRate), "successful joins")}${kpiCard("Failed joins", percent(qualityData.failedJoinRate), "threshold 20%")}${kpiCard("Expired sessions", fmtNumber(qualityData.expiredSessionCount), "heartbeat loss")}${kpiCard("Duplicate sessions", fmtNumber(qualityData.duplicateSessionCount), "same learner tabs")}</section>
      <section class="grid two"><article class="card"><h2>Connection quality</h2>${miniBars(qualityData.points || [], "failedJoinRate", "bucketStart")}</article><article class="card"><h2>Staff coverage</h2>${miniBars(coverageData.points || [], "staffConnectedSeconds", "bucketStart")}</article></section>
    </section>`));
  } catch (error) {
    res.send(page(req, "Platform Quality", adminApiError(error)));
  }
});

app.get("/admin/attendance", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const filters = attendanceQuery(req);
    const [users, dashboard] = await Promise.all([
      campusApi(`/attendance/users${queryString({ ...filters, limit: 100, offset: 0 })}`),
      campusApi(`/attendance/dashboard${queryString(filters)}`)
    ]);
    const items = users?.items || [];
    res.send(page(req, "Attendance", `<section class="card attendance-page attendance-overview">
      <form class="filters">
        <input type="date" name="from" value="${h(filters.from)}">
        <input type="date" name="to" value="${h(filters.to)}">
        <input name="search" value="${h(filters.search)}" placeholder="Username, email, UUID">
        <input name="mapId" value="${h(filters.mapId)}" placeholder="Map ID">
        <input name="cursusId" value="${h(filters.cursusId)}" placeholder="Cursus ID">
        <input name="cursusSessionId" value="${h(filters.cursusSessionId)}" placeholder="Session ID">
        <input name="minimumHours" value="${h(filters.minimumHours)}" placeholder="Min hours">
        <label class="check"><input type="checkbox" name="onlineOnly" value="true"${filters.onlineOnly === "true" ? " checked" : ""}> Online</label>
        <input type="hidden" name="timezone" value="${h(filters.timezone)}">
        <button>Filter</button>
        <a class="button" href="/admin/attendance/dashboard${queryString(filters)}">Dashboard</a>
        <a class="button" href="/admin/reports${queryString(filters)}">Reports</a>
      </form>
      <div class="attendance-toolbar">
        <div>
          <p class="metric-kicker">Attendance overview</p>
          <h2>Campus activity</h2>
        </div>
        <span class="metric-context">Timezone: ${h(filters.timezone)}</span>
      </div>
      <div class="summary-grid attendance-metrics overview-metrics">
        <article class="metric-card metric-card-live"><span class="metric-icon" aria-hidden="true"></span><small>Users online now</small><strong>${fmtNumber(dashboard.activeUsersNow)}</strong><span>Live sessions</span></article>
        <article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Unique attendees</small><strong>${fmtNumber(dashboard.uniqueAttendees)}</strong><span>Filtered users</span></article>
        <article class="metric-card metric-card-wide"><span class="metric-icon" aria-hidden="true"></span><small>Total connected hours</small><strong>${fmtNumber(dashboard.connectedHours)}</strong><span>Accumulated duration</span></article>
        <article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Average hours/user</small><strong>${fmtNumber(dashboard.averageHoursPerAttendee)}</strong><span>Per attendee</span></article>
        <article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Total sessions</small><strong>${fmtNumber(dashboard.totalSessions)}</strong><span>Joined sessions</span></article>
        <article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Peak concurrent users</small><strong>${fmtNumber(dashboard.peakConcurrentUsers)}</strong><span>Highest overlap</span></article>
      </div>
      <div class="table-wrap"><table><thead><tr><th>Username</th><th>Full/display name</th><th>Email</th><th>Cursus session</th><th>Days attended</th><th>Total hours</th><th>Average/day</th><th>First attendance</th><th>Last attendance</th><th>Online</th><th>Actions</th></tr></thead><tbody>
        ${items.map((row) => `<tr><td><strong>${h(row.username)}</strong><small>${h(row.userUuid)}</small></td><td>${h(row.displayName || "—")}</td><td>${h(row.email || "—")}</td><td>${h(row.cursusSessionName || "—")}</td><td>${fmtNumber(row.daysAttended)}</td><td>${fmtHours(row.totalConnectedSeconds)}</td><td>${fmtDuration(row.averageDailySeconds)}</td><td>${fmtDate(row.firstAttendanceAt)}</td><td>${fmtDate(row.lastAttendanceAt)}</td><td>${badge(row.currentlyOnline ? "active" : "inactive")}</td><td><a href="/admin/attendance/users/${encodeURIComponent(row.userUuid)}${queryString({ month: filters.from ? filters.from.slice(0, 7) : "", timezone: filters.timezone })}">Calendar</a></td></tr>`).join("") || `<tr><td colspan="11" class="empty">No attendance users found.</td></tr>`}
      </tbody></table></div>
    </section>`));
  } catch (error) {
    res.send(page(req, "Attendance", adminApiError(error)));
  }
});

app.get("/admin/attendance/users/:userUuid", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const timezone = String(req.query.timezone || reportTimezone());
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : new Date().toISOString().slice(0, 7);
    const selectedDate = String(req.query.date || "");
    const [calendar, detail] = await Promise.all([
      campusApi(`/attendance/users/${encodeURIComponent(req.params.userUuid)}/calendar${queryString({ month, timezone })}`),
      /^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ? campusApi(`/attendance/users/${encodeURIComponent(req.params.userUuid)}/days/${encodeURIComponent(selectedDate)}${queryString({ timezone })}`) : Promise.resolve(null)
    ]);
    const previousMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
    const nextMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7);
    res.send(page(req, `Attendance · ${calendar.user.username}`, `<section class="card attendance-page attendance-user-page">
      <div class="section-heading"><div><h2>${h(calendar.user.username)}</h2><p>${h(calendar.user.displayName || "")} ${calendar.user.email ? `· ${h(calendar.user.email)}` : ""}</p></div><span class="badge active">Timezone: ${h(timezone)}</span></div>
      <div class="actions-row"><a class="button" href="/admin/attendance/users/${encodeURIComponent(req.params.userUuid)}${queryString({ month: previousMonth, timezone })}">Previous</a><strong>${h(month)}</strong><a class="button" href="/admin/attendance/users/${encodeURIComponent(req.params.userUuid)}${queryString({ month: nextMonth, timezone })}">Next</a><a class="button" href="/admin/attendance">Back to list</a></div>
      <div class="summary-grid attendance-metrics user-metrics"><article class="metric-card metric-card-wide"><span class="metric-icon" aria-hidden="true"></span><small>Total monthly hours</small><strong>${fmtHours(calendar.summary.totalConnectedSeconds)}</strong><span>${h(month)} total</span></article><article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Days attended</small><strong>${fmtNumber(calendar.summary.daysAttended)}</strong><span>Calendar days</span></article><article class="metric-card"><span class="metric-icon" aria-hidden="true"></span><small>Average attended day</small><strong>${fmtDuration(calendar.summary.averageDailySeconds)}</strong><span>Daily average</span></article></div>
      ${renderAttendanceCalendarGrid(req.params.userUuid, calendar, { month, timezone, selectedDate, detail })}
      ${detail ? `<article><h2>${h(detail.date)} detail</h2><div class="grid two"><div>${detail.intervals.map((interval) => `<div class="status-row"><span>${fmtDate(interval.start)} – ${fmtDate(interval.end)}</span><strong>${fmtDuration(interval.connectedSeconds)}</strong></div>`).join("") || `<p class="muted">No merged intervals.</p>`}</div><div><div class="status-row"><span>Total unique hours</span><strong>${fmtDuration(detail.connectedSeconds)}</strong></div><div class="status-row"><span>Raw sessions</span><strong>${fmtNumber(detail.sessions.length)}</strong></div><div class="status-row"><span>Interactions</span><strong>${fmtNumber(detail.interactionCount)}</strong></div><div class="status-row"><span>Open/stale indicator</span><strong>${detail.hasOpenSession ? "Open" : "Closed"}</strong></div></div></div></article>` : ""}
    </section>`));
  } catch (error) {
    res.send(page(req, "Attendance calendar", adminApiError(error)));
  }
});

app.get("/admin/attendance/dashboard", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const filters = attendanceQuery(req);
    const dashboard = await campusApi(`/attendance/dashboard${queryString(filters)}`);
    res.send(page(req, "Attendance dashboard", `<section class="card">
      <form class="filters"><input type="date" name="from" value="${h(filters.from)}"><input type="date" name="to" value="${h(filters.to)}"><input name="username" value="${h(filters.username)}" placeholder="Username"><input name="mapId" value="${h(filters.mapId)}" placeholder="Map ID"><input name="cursusSessionId" value="${h(filters.cursusSessionId)}" placeholder="Session ID"><input type="hidden" name="timezone" value="${h(filters.timezone)}"><button>Filter</button><a class="button" href="/admin/attendance${queryString(filters)}">User list</a></form>
      <div class="summary-grid"><article><small>Unique attendees</small><strong>${fmtNumber(dashboard.uniqueAttendees)}</strong></article><article><small>Connected hours</small><strong>${fmtNumber(dashboard.connectedHours)}</strong></article><article><small>Active users now</small><strong>${fmtNumber(dashboard.activeUsersNow)}</strong></article><article><small>Attendance days</small><strong>${fmtNumber(dashboard.attendanceDays)}</strong></article><article><small>Median hours/user</small><strong>${fmtNumber(dashboard.medianHoursPerAttendee)}</strong></article><article><small>Total interactions</small><strong>${fmtNumber(dashboard.totalInteractions)}</strong></article></div>
      <div class="grid two"><article><h2>Daily trend</h2>${(dashboard.dailyTrend || []).map((row) => `<div class="status-row"><span>${h(row.date)} · ${fmtNumber(row.uniqueAttendees)} users</span><strong>${fmtDuration(row.connectedSeconds)}</strong></div>`).join("") || `<p class="muted">No trend data.</p>`}</article><article><h2>Most active users</h2>${(dashboard.topUsers || []).map((row) => `<div class="status-row"><span><a href="/admin/attendance/users/${encodeURIComponent(row.userUuid)}">${h(row.username)}</a></span><strong>${fmtDuration(row.totalConnectedSeconds)}</strong></div>`).join("") || `<p class="muted">No users.</p>`}</article></div>
      <article><h2>Map and cursus-session summary</h2><div class="table-wrap"><table><thead><tr><th>Type</th><th>Name</th><th>Unique attendees</th><th>Active now</th><th>Connected hours</th><th>Sessions</th></tr></thead><tbody>${[...(dashboard.maps || []).map((row) => `<tr><td>Map</td><td>${h(row.mapName || row.mapSlug || row.campusMapId || "Unassigned")}</td><td>${fmtNumber(row.uniqueAttendees)}</td><td>${fmtNumber(row.activeUsersNow)}</td><td>${fmtNumber(row.connectedHours)}</td><td>${fmtNumber(row.sessionCount)}</td></tr>`), ...(dashboard.cursusSessions || []).map((row) => `<tr><td>Cursus session</td><td>${h(row.cursusSessionName || row.cursusSessionId || "Unassigned")}</td><td>${fmtNumber(row.uniqueAttendees)}</td><td>${fmtNumber(row.activeUsersNow)}</td><td>${fmtNumber(row.connectedHours)}</td><td>${fmtNumber(row.sessionCount)}</td></tr>`)].join("") || `<tr><td colspan="6" class="empty">No dashboard rows.</td></tr>`}</tbody></table></div></article>
    </section>`));
  } catch (error) {
    res.send(page(req, "Attendance dashboard", adminApiError(error)));
  }
});

app.get("/admin/interactions", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const username = String(req.query.username || "");
    const eventType = String(req.query.eventType || "");
    const eventCategory = String(req.query.eventCategory || "");
    const timezone = String(req.query.timezone || reportTimezone());
    const pageNumber = Math.max(Number(req.query.page || 1), 1);
    const response = await campusApi(`/interactions/daily${queryString({ from, to, username, eventType, eventCategory, timezone, page: pageNumber, pageSize: 25 })}`);
    const items = response?.items || [];
    const total = Number(response?.pagination?.total || 0);
    const totalInteractions = items.reduce((sum, item) => sum + Number(item.totalInteractions || 0), 0);
    const categoryCount = (item, category) => Number((item.categories || []).find((row) => row.category === category)?.count || 0);
    const typeCounts = new Map();
    for (const item of items) for (const type of item.types || []) typeCounts.set(type.eventType, (typeCounts.get(type.eventType) || 0) + Number(type.count || 0));
    const topType = [...typeCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    res.send(page(req, "Interactions", `<section class="card">
      <div class="section-heading"><div><h2>Daily player interactions</h2><p>Actions performed by Gateway git_username, grouped by local report day and type.</p></div><a class="button" href="/admin/interactions/export.csv${queryString({ from, to, username, eventType, eventCategory, timezone })}">Export CSV</a></div>
      <form class="filters"><label>From<input type="date" name="from" value="${h(from)}"></label><label>To<input type="date" name="to" value="${h(to)}"></label><label>Gateway username<input name="username" value="${h(username)}" placeholder="Exact git_username"></label><label>Category<select name="eventCategory"><option value="">All categories</option>${["peer","group","chat","meeting","map"].map((value) => `<option value="${value}"${selected(eventCategory,value)}>${value}</option>`).join("")}</select></label><label>Type<input name="eventType" value="${h(eventType)}" placeholder="map.action.triggered"></label><input type="hidden" name="timezone" value="${h(timezone)}"><button>Apply filters</button><a class="button" href="/admin/interactions">Clear filters</a></form>
      <div class="summary-grid"><article><small>Players with interactions</small><strong>${fmtNumber(total)}</strong><span>daily player rows</span></article><article><small>Total interactions</small><strong>${fmtNumber(totalInteractions)}</strong><span>on this page</span></article><article><small>Average per player-day</small><strong>${items.length ? fmtNumber(Math.round(totalInteractions/items.length)) : "0"}</strong><span>actions performed</span></article><article><small>Most frequent type</small><strong class="metric-text">${h(topType?.[0] || "—")}</strong><span>${topType ? fmtNumber(topType[1]) : "No data"}</span></article></div>
      <p class="muted report-context">Timezone: ${h(timezone)}${from || to ? ` · Range: ${h(from || "earliest")} to ${h(to || "latest")}` : ""}</p>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Username</th><th>Display name</th><th>Total</th><th>Peer</th><th>Group</th><th>Chat</th><th>Meeting</th><th>Map</th><th>Unique peers</th><th>First</th><th>Last</th><th>Action</th></tr></thead><tbody>${items.map((item) => `<tr><td>${h(item.date)}</td><td><strong>${h(item.username)}</strong></td><td>${h(item.displayName || "—")}</td><td><strong>${fmtNumber(item.totalInteractions)}</strong></td><td>${fmtNumber(categoryCount(item,"peer"))}</td><td>${fmtNumber(categoryCount(item,"group"))}</td><td>${fmtNumber(categoryCount(item,"chat"))}</td><td>${fmtNumber(categoryCount(item,"meeting"))}</td><td>${fmtNumber(categoryCount(item,"map"))}</td><td>${fmtNumber(item.uniquePeerCount)}</td><td>${fmtDate(item.firstInteractionAt)}</td><td>${fmtDate(item.lastInteractionAt)}</td><td><a class="button" href="/admin/interactions/${encodeURIComponent(item.username)}/${encodeURIComponent(item.date)}${queryString({ timezone })}">Open detail</a></td></tr>`).join("") || `<tr><td colspan="13" class="empty">No interactions for the selected period and filters.</td></tr>`}</tbody></table></div>
      <div class="pagination"><span>Page ${fmtNumber(pageNumber)} · ${fmtNumber(total)} rows</span>${pageNumber > 1 ? `<a class="button" href="/admin/interactions${queryString({ from,to,username,eventType,eventCategory,timezone,page:pageNumber-1 })}">Previous</a>` : ""}${pageNumber*25 < total ? `<a class="button" href="/admin/interactions${queryString({ from,to,username,eventType,eventCategory,timezone,page:pageNumber+1 })}">Next</a>` : ""}</div>
    </section>`));
  } catch (error) {
    res.send(page(req, "Interactions", adminApiError(error)));
  }
});

app.get("/admin/interactions/export.csv", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const response = await campusApiRaw(`/interactions/daily/export.csv${queryString({
      from: req.query.from,
      to: req.query.to,
      username: req.query.username,
      eventType: req.query.eventType,
      eventCategory: req.query.eventCategory,
      timezone: req.query.timezone || reportTimezone()
    })}`);
    res.setHeader("content-type", response.headers.get("content-type") || "text/csv; charset=utf-8");
    res.setHeader("content-disposition", response.headers.get("content-disposition") || 'attachment; filename="daily-user-interactions.csv"');
    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.status(502).send(page(req, "Interaction export", adminApiError(error)));
  }
});

app.get("/admin/interactions/:username/:date", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const timezone = String(req.query.timezone || reportTimezone());
    const data = await campusApi(`/interactions/users/${encodeURIComponent(req.params.username)}/days/${encodeURIComponent(req.params.date)}${queryString({ timezone })}`);
    const report = data.report;
    res.send(page(req, `Interactions · ${report.username}`, `<section class="card"><div class="section-heading"><div><p class="eyebrow">${h(report.date)} · ${h(report.timezone)}</p><h2>${h(report.username)}</h2><p>${h(report.displayName || "Gateway player")} · ${fmtNumber(report.totalInteractions)} interactions performed</p></div><a class="button" href="/admin/interactions${queryString({ username: report.username, from: report.date, to: report.date, timezone })}">Back to report</a></div><div class="summary-grid">${(report.categories || []).map((item) => `<article><small>${h(item.category)}</small><strong>${fmtNumber(item.count)}</strong><span>interactions</span></article>`).join("")}<article><small>Unique peers</small><strong>${fmtNumber(report.uniquePeerCount)}</strong><span>distinct targets</span></article></div><h2>Interaction types</h2><div class="table-wrap"><table><thead><tr><th>Type</th><th>Category</th><th>Count</th><th>Unique targets</th></tr></thead><tbody>${(report.types || []).map((item) => `<tr><td><code>${h(item.eventType)}</code></td><td>${badge(item.eventCategory)}</td><td>${fmtNumber(item.count)}</td><td>${fmtNumber(item.uniqueTargetCount)}</td></tr>`).join("")}</tbody></table></div><h2 class="section-title-spaced">Chronological events</h2><div class="interaction-timeline">${(data.events || []).slice().reverse().map((event) => `<article class="activity"><strong>${h(event.eventType)}</strong><span>${fmtDate(event.occurredAt)} · target: ${h(event.targetUsername || "—")} · ${h(event.roomName || event.roomId || event.mapSlug || event.world || "No room context")}</span></article>`).join("") || `<p class="muted">No raw events available for this day.</p>`}</div></section>`));
  } catch (error) {
    res.status(error.status === 404 ? 404 : 200).send(page(req, "Interaction detail", adminApiError(error)));
  }
});

app.get("/admin/reports", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  const filters = attendanceQuery(req);
  res.send(page(req, "Reports", `<section class="card">
    <div class="section-heading"><div><h2>Attendance exports</h2><p>Download user-day attendance reports through Admin Space.</p></div></div>
    <form class="filters">
      <input type="date" name="from" value="${h(filters.from)}">
      <input type="date" name="to" value="${h(filters.to)}">
      <input name="username" value="${h(filters.username)}" placeholder="Username">
      <input name="mapId" value="${h(filters.mapId)}" placeholder="Map ID">
      <input name="cursusId" value="${h(filters.cursusId)}" placeholder="Cursus ID">
      <input name="cursusSessionId" value="${h(filters.cursusSessionId)}" placeholder="Session ID">
      <input type="hidden" name="timezone" value="${h(filters.timezone)}">
      <button>Update</button>
    </form>
    <div class="actions-row">
      <a class="button primary-link" href="/admin/reports/attendance/download${queryString({ ...filters, format: "csv" })}">Download CSV</a>
      <a class="button primary-link" href="/admin/reports/attendance/download${queryString({ ...filters, format: "xlsx" })}">Download XLSX</a>
      <a class="button" href="/admin/attendance${queryString(filters)}">View attendance table</a>
    </div>
    <p class="muted">The browser receives only the Admin Space download URL. Internal Play hostnames and bearer tokens stay server-side.</p>
  </section>`));
});

app.get("/admin/reports/attendance/download", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), async (req, res) => {
  try {
    const filters = attendanceQuery(req);
    const format = String(req.query.format || "csv") === "xlsx" ? "xlsx" : "csv";
    const response = await campusApiRaw(`/attendance/export${queryString({ ...filters, format })}`, {
      headers: {
        "x-admin-user": String(req.admin.id),
        "x-admin-email": String(req.admin.email || "")
      }
    });
    const contentType = response.headers.get("content-type") || (format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv");
    const disposition = response.headers.get("content-disposition") || `attachment; filename="1122-attendance.${format}"`;
    res.setHeader("content-type", contentType);
    res.setHeader("content-disposition", disposition);
    const buffer = Buffer.from(await response.arrayBuffer());
    audit(req.admin.id, "ATTENDANCE_EXPORT", "attendance_report", format, { filters, format, bytes: buffer.length });
    res.send(buffer);
  } catch (error) {
    res.status(502).send(page(req, "Attendance export", adminApiError(error)));
  }
});

app.get("/admin/audit", requireRoles("CAMPUS_ADMIN"), async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 500);
    const offset = Math.max(Number(req.query.offset || 0), 0);
    const data = await campusApi(`/audit-logs${queryString({ limit, offset })}`);
    const items = data?.items || [];
    const nextOffset = offset + limit;
    const previousOffset = Math.max(offset - limit, 0);
    res.send(page(req, "Campus audit", `<section class="card">
      <div class="section-heading">
        <div>
          <h2>Campus admin audit trail</h2>
          <p>Administrative actions captured by the 1122 play analytics API. This is separate from the legacy local admin-space audit table.</p>
        </div>
        <span class="badge active">${fmtNumber(items.length)} rows</span>
      </div>
      <form class="filters">
        <label>Page size<select name="limit">
          ${[50, 100, 250, 500].map((value) => `<option value="${value}"${value === limit ? " selected" : ""}>${value}</option>`).join("")}
        </select></label>
        <input type="hidden" name="offset" value="0">
        <button>Refresh</button>
        <a class="button" href="/audit-logs">Open legacy local audit</a>
      </form>
      <div class="table-wrap"><table><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Target</th><th>Before</th><th>After</th><th>IP hash</th></tr></thead><tbody>
      ${items.map((log) => `<tr>
        <td>${fmtDate(log.createdAt)}</td>
        <td><strong>${h(log.adminEmail || log.adminUserUuid || "System")}</strong><small>${h(log.adminUserUuid || "—")}</small></td>
        <td><strong>${h(log.action)}</strong></td>
        <td><strong>${h(log.targetType)}</strong><small>${h(log.targetId || "—")}</small></td>
        <td><pre class="json-cell">${h(fmtJson(log.before))}</pre></td>
        <td><pre class="json-cell">${h(fmtJson(log.after))}</pre></td>
        <td><code>${h(log.ipHash || "—")}</code></td>
      </tr>`).join("") || `<tr><td colspan="7" class="empty">No campus audit records returned yet.</td></tr>`}
      </tbody></table></div>
      <div class="actions-row">
        <a class="button${offset === 0 ? " disabled-link" : ""}"${offset === 0 ? "" : ` href="/admin/audit${queryString({ limit, offset: previousOffset })}"`}>Previous</a>
        <a class="button${items.length < limit ? " disabled-link" : ""}"${items.length < limit ? "" : ` href="/admin/audit${queryString({ limit, offset: nextOffset })}"`}>Next</a>
      </div>
    </section>`));
  } catch (error) {
    res.send(page(req, "Campus audit", adminApiError(error)));
  }
});

app.get("/admin/settings", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => {
  const effectiveSettings = analyticsSettings.map((setting) => ({
    ...setting,
    envValue: process.env[setting.key] || "",
    savedValue: getSettingValue(setting.key, ""),
    effectiveValue: process.env[setting.key] || getSettingValue(setting.key, "")
  }));
  const envExport = effectiveSettings
    .map((setting) => `${setting.key}=${setting.savedValue || setting.effectiveValue || ""}`)
    .join("\n");
  res.send(page(req, "Analytics settings", `<section class="card">
    <div class="section-heading">
      <div>
        <h2>Analytics and badge configuration</h2>
        <p>Saved values are stored in admin-space. The play service still reads these settings from environment variables at startup, so restart play after applying the exported values.</p>
      </div>
    </div>
    <form method="post" action="/admin/settings" class="form-grid">
      ${csrf(req)}
      ${effectiveSettings.map((setting) => setting.type === "boolean"
        ? `<label class="check span-2"><input type="checkbox" name="${h(setting.key)}" value="true"${(setting.savedValue || setting.effectiveValue || "").toString() === "true" ? " checked" : ""}> <span><strong>${h(setting.label)}</strong><small>${h(setting.description)}</small></span></label>`
        : `<label class="span-2">${h(setting.label)}<input name="${h(setting.key)}" value="${h(setting.savedValue || setting.effectiveValue || "")}" ${setting.type === "number" ? 'inputmode="numeric"' : ""}><small>${h(setting.description)}</small></label>`
      ).join("")}
      <div class="span-2 actions-row">
        <button class="primary">Save analytics settings</button>
        <a class="button" href="/settings">Open full settings table</a>
      </div>
    </form>
  </section>
  <section class="grid two">
    <article class="card">
      <h2>Saved values</h2>
      <div class="table-wrap"><table><thead><tr><th>Setting</th><th>Saved</th><th>Current env</th></tr></thead><tbody>
      ${effectiveSettings.map((setting) => `<tr><td><code>${h(setting.key)}</code></td><td>${h(setting.savedValue || "—")}</td><td>${h(setting.envValue || "—")}</td></tr>`).join("")}
      </tbody></table></div>
    </article>
    <article class="card">
      <h2>Environment export</h2>
      <p class="muted">Apply these to the play service environment, then restart the stack or the play container.</p>
      <pre class="json-cell env-export">${h(envExport)}</pre>
    </article>
  </section>`));
});

app.post("/admin/settings", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), verifyCsrf, (req, res) => {
  for (const setting of analyticsSettings) {
    const value = setting.type === "boolean" ? (req.body[setting.key] ? "true" : "false") : String(req.body[setting.key] || "").trim();
    upsertSettingValue(setting.key, value, setting.type, "analytics", false);
  }
  audit(req.admin.id, "UPDATE", "analytics_settings", "vc-analytics");
  flash(req, "success", "Analytics settings saved in admin-space. Restart play after applying the environment export.");
  res.redirect("/admin/settings");
});

app.get("/campus-users", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), (req, res) => {
  const q = String(req.query.q || "").trim();
  const status = String(req.query.status || "");
  const users = db.prepare(`SELECT * FROM campus_users WHERE (? = '' OR email LIKE ? OR full_name LIKE ? OR provider_user_id LIKE ?) AND (? = '' OR status = ?) ORDER BY last_login_at DESC, id DESC`)
    .all(q, `%${q}%`, `%${q}%`, `%${q}%`, status, status);
  res.send(page(req, "Campus users", `<section class="card"><form class="filters"><input name="q" value="${h(q)}" placeholder="Search name, email, provider ID"><select name="status"><option value="">All statuses</option>${statuses.map((item) => `<option${selected(status, item)}>${item}</option>`).join("")}</select><button>Filter</button></form><div class="table-wrap"><table><thead><tr><th>User</th><th>Provider ID</th><th>Status</th><th>Last login</th><th>Action</th></tr></thead><tbody>${users.map((user) => `<tr><td><a href="/campus-users/${user.id}"><strong>${h(user.full_name || "Unnamed user")}</strong></a><small>${h(user.email || "No email")}</small></td><td><code>${h(user.provider_user_id)}</code></td><td>${badge(user.status)}</td><td>${h(user.last_login_at || "Never")}</td><td><form method="post" action="/campus-users/${user.id}/status" class="inline">${csrf(req)}<select name="status">${statuses.map((item) => `<option${selected(user.status, item)}>${item}</option>`).join("")}</select><button>Save</button></form></td></tr>`).join("") || `<tr><td colspan="5" class="empty">No campus users found. Profiles appear after successful OAuth login.</td></tr>`}</tbody></table></div></section>`));
});
app.get("/campus-users/:id", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), (req, res) => {
  const user = db.prepare("SELECT * FROM campus_users WHERE id=?").get(req.params.id); if (!user) return res.status(404).send("Campus user not found");
  let profile = user.raw_profile_json || "{}"; try { profile = JSON.stringify(JSON.parse(profile), null, 2); } catch {}
  res.send(page(req, "Campus user profile", `<section class="grid two"><article class="card"><h2>${h(user.full_name || "Unnamed user")}</h2>${user.photo_url ? `<img class="profile-avatar" src="${h(user.photo_url)}" alt="">` : ""}<div class="status-row"><span>Email</span><strong>${h(user.email || "—")}</strong></div><div class="status-row"><span>Provider user ID</span><code>${h(user.provider_user_id)}</code></div><div class="status-row"><span>Status</span>${badge(user.status)}</div><div class="status-row"><span>Last login</span><span>${h(user.last_login_at || "Never")}</span></div></article><article class="card"><h2>OAuth profile data</h2><pre class="profile-data">${h(profile)}</pre></article></section>`));
});
app.post("/campus-users/:id/status", requireRoles("CAMPUS_ADMIN", "USER_MANAGER"), verifyCsrf, (req, res) => {
  if (!statuses.includes(req.body.status)) return res.status(400).send("Invalid status");
  db.prepare("UPDATE campus_users SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.body.status, req.params.id);
  audit(req.admin.id, "UPDATE_STATUS", "campus_user", req.params.id);
  flash(req, "success", "Campus user status updated.");
  res.redirect("/campus-users");
});

app.get("/admin-users", requireRoles("CAMPUS_ADMIN"), (req, res) => {
  const users = db.prepare("SELECT id, email, full_name, role, status, must_change_password, last_login_at FROM admin_users ORDER BY id").all();
  res.send(page(req, "Admin users", `<section class="grid admin-grid"><article class="card"><h2>Administrators</h2><div class="table-wrap"><table><thead><tr><th>Admin</th><th>Role</th><th>Status</th><th>Security</th><th>Action</th></tr></thead><tbody>${users.map((user) => `<tr><td><strong>${h(user.full_name)}</strong><small>${h(user.email)}</small></td><td>${h(user.role)}</td><td>${badge(user.status)}</td><td>${user.must_change_password ? "Password change required" : "Current"}</td><td><a href="/admin-users/${user.id}">Edit</a></td></tr>`).join("")}</tbody></table></div></article><article class="card"><h2>Create admin</h2><form method="post" action="/admin-users" class="stack">${csrf(req)}<label>Full name<input name="full_name" required></label><label>Email<input type="email" name="email" required></label><label>Role<select name="role">${roles.map((role) => `<option>${role}</option>`).join("")}</select></label><label>Temporary password<input type="password" name="password" minlength="12" required></label><button class="primary">Create administrator</button></form></article></section>`));
});
app.post("/admin-users", requireRoles("CAMPUS_ADMIN"), verifyCsrf, (req, res) => {
  if (!roles.includes(req.body.role) || String(req.body.password || "").length < 12) return res.status(400).send("Invalid role or password");
  try {
    const result = db.prepare("INSERT INTO admin_users (email, password_hash, full_name, role, status, must_change_password) VALUES (?, ?, ?, ?, 'active', 1)")
      .run(String(req.body.email).trim().toLowerCase(), bcrypt.hashSync(req.body.password, 12), req.body.full_name, req.body.role);
    audit(req.admin.id, "CREATE", "admin_user", result.lastInsertRowid);
    flash(req, "success", "Administrator created.");
  } catch (error) { flash(req, "error", error.code === "SQLITE_CONSTRAINT_UNIQUE" ? "That email already exists." : "Unable to create administrator."); }
  res.redirect("/admin-users");
});
app.get("/admin-users/:id", requireRoles("CAMPUS_ADMIN"), (req, res) => {
  const user = db.prepare("SELECT id, email, full_name, role, status, must_change_password FROM admin_users WHERE id = ?").get(req.params.id);
  if (!user) return res.status(404).send("Admin not found");
  res.send(page(req, "Edit administrator", `<section class="card narrow"><form method="post" action="/admin-users/${user.id}" class="stack">${csrf(req)}<label>Full name<input name="full_name" value="${h(user.full_name)}" required></label><label>Email<input type="email" name="email" value="${h(user.email)}" required></label><label>Role<select name="role">${roles.map((role) => `<option${selected(user.role, role)}>${role}</option>`).join("")}</select></label><label>Status<select name="status"><option${selected(user.status, "active")}>active</option><option${selected(user.status, "inactive")}>inactive</option></select></label><label>New password (optional)<input type="password" name="password" minlength="12"></label><label class="check"><input type="checkbox" name="must_change_password"${checked(user.must_change_password)}> Force password change</label><button class="primary">Save administrator</button></form></section>`));
});
app.post("/admin-users/:id", requireRoles("CAMPUS_ADMIN"), verifyCsrf, (req, res) => {
  if (!roles.includes(req.body.role) || !["active", "inactive"].includes(req.body.status)) return res.status(400).send("Invalid values");
  if (Number(req.params.id) === req.admin.id && req.body.status !== "active") return res.status(400).send("You cannot deactivate your own account");
  db.prepare("UPDATE admin_users SET email = ?, full_name = ?, role = ?, status = ?, must_change_password = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(String(req.body.email).trim().toLowerCase(), req.body.full_name, req.body.role, req.body.status, req.body.must_change_password ? 1 : 0, req.params.id);
  if (req.body.password) db.prepare("UPDATE admin_users SET password_hash = ?, must_change_password = 1 WHERE id = ?").run(bcrypt.hashSync(req.body.password, 12), req.params.id);
  audit(req.admin.id, "UPDATE", "admin_user", req.params.id);
  flash(req, "success", "Administrator updated."); res.redirect("/admin-users");
});

function mapForm(req, map = null) {
  const editing = Boolean(map);
  const value = (key, fallback = "") => h(map?.[key] ?? fallback);
  return `<form method="post" action="${editing ? `/maps/${map.id}` : "/maps"}" class="stack map-form">${csrf(req)}
    <fieldset><legend>Identity</legend>
      <div class="form-grid"><label>Name<input name="name" value="${value("name")}" autocomplete="off" required></label><label>Slug<input name="slug" value="${value("slug")}" placeholder="sahara-main"${editing ? " required" : ""}></label><label class="span-2">Description<textarea name="description">${value("description")}</textarea></label></div>
    </fieldset>
    <fieldset><legend>Routing</legend>
      <div class="form-grid"><label class="span-2">Play path<input name="play_path" value="${value("play_path", map?.url || "")}" placeholder="/~/sahara-july-2026/main.wam" required><small class="field-help">The campus route used to open this map.</small></label><label>Map type<select name="map_type">${["remote_map_url", "tmj", "wam", "room_redirect"].map((type) => `<option value="${type}"${selected(map?.map_type || "remote_map_url", type)}>${type}</option>`).join("")}</select></label>${editing ? `<label>Status<select name="status">${["draft", "active", "archived", "inactive"].map((status) => `<option${selected(map.status, status)}>${status}</option>`).join("")}</select></label>` : ""}</div>
    </fieldset>
    <fieldset><legend>Map resources</legend>
      <div class="form-grid"><label>Map URL<input type="url" name="map_url" value="${value("map_url", map?.url || "")}" placeholder="https://campus.1122.academy/maps/sahara/main.tmj"></label><label>WAM URL<input type="url" name="wam_url" value="${value("wam_url")}" placeholder="https://campus.1122.academy/maps/sahara/main.wam"></label></div>
    </fieldset>
    <fieldset><legend>Availability</legend>
      <div class="check-grid"><label class="check"><input type="checkbox" name="authentication_mandatory"${editing ? checked(map.authentication_mandatory) : " checked"}> Authentication mandatory</label><label class="check"><input type="checkbox" name="is_default"${editing ? checked(map.is_default) : ""}> Default start room</label></div>
    </fieldset>
    <button class="primary">${editing ? "Save map" : "Add map"}</button>
  </form>`;
}

app.get("/maps", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), (req, res) => {
  const maps = db.prepare("SELECT * FROM maps WHERE deleted_at IS NULL ORDER BY is_default DESC, name").all().map(withEffectivePlayPath);
  const assignmentCounts = new Map(db.prepare("SELECT campus_map_id, COUNT(*) count FROM campus_map_cursus_sessions WHERE status='active' AND deleted_at IS NULL GROUP BY campus_map_id").all().map((row) => [Number(row.campus_map_id), row.count]));
  res.send(page(req, "Map management", `<section class="grid admin-grid"><article class="card"><div class="section-heading"><div><h2>Campus maps</h2><p>Manage routing, availability, and cursus-session assignments.</p></div><span class="badge info">${fmtNumber(maps.length)} maps</span></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Play path</th><th>Default</th><th>Assignments</th><th>Status</th><th>Action</th></tr></thead><tbody>${maps.map((map) => `<tr><td><strong>${h(map.name)}</strong><small>${h(map.slug || "")}${map.description ? ` · ${h(map.description)}` : ""}</small></td><td><div class="copy-value"><code>${h(map.play_path || map.url)}</code><button type="button" class="copy-button" data-copy="${h(map.play_path || map.url)}" aria-label="Copy play path for ${h(map.name)}">Copy</button></div></td><td>${map.is_default ? `<span class="badge assigned">Default</span>` : "—"}</td><td>${fmtNumber(assignmentCounts.get(Number(map.id)) || 0)}</td><td>${badge(map.status)}</td><td><a class="button" href="/maps/${map.id}">Edit</a></td></tr>`).join("") || `<tr><td colspan="6" class="empty">No maps configured. Add the first campus map using this page.</td></tr>`}</tbody></table></div></article><article class="card"><div class="section-heading"><div><h2>Add map</h2><p>Create a campus route without changing map-resolution behavior.</p></div></div>${mapForm(req)}</article></section>`));
});
app.post("/maps", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  try {
    const playPath = validatePlayPath(req.body.play_path);
    const slug = String(req.body.slug || req.body.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const mapType = ["wam", "tmj", "remote_map_url", "room_redirect"].includes(req.body.map_type) ? req.body.map_type : "remote_map_url";
    if ((mapType === "remote_map_url" || mapType === "tmj") && !req.body.map_url) throw new Error("Map URL is required for this map type");
    if (mapType === "wam" && !req.body.wam_url) throw new Error("WAM URL is required for WAM maps");
    const storedPlayPath = normalizeMapInputPlayPath({ playPath, mapType, mapUrl: req.body.map_url || "" });
    const transaction = db.transaction(() => {
      if (req.body.is_default) db.prepare("UPDATE maps SET is_default = 0").run();
      const result = db.prepare(`INSERT INTO maps (name, slug, url, play_path, map_type, map_url, wam_url, description, authentication_mandatory, is_default, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`).run(req.body.name, slug, req.body.map_url || req.body.wam_url || storedPlayPath, storedPlayPath, mapType, req.body.map_url || null, req.body.wam_url || null, req.body.description, req.body.authentication_mandatory ? 1 : 0, req.body.is_default ? 1 : 0);
      if (req.body.is_default) db.prepare("INSERT INTO settings (key, value, type, category) VALUES ('START_ROOM_URL', ?, 'string', 'maps') ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(storedPlayPath);
      return result.lastInsertRowid;
    });
    const id = transaction(); audit(req.admin.id, "CREATE", "map", id); flash(req, "success", "Map added.");
  } catch (error) { flash(req, "error", error.message || "Unable to add map."); }
  res.redirect("/maps");
});
app.get("/maps/:id", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), (req, res) => {
  const map = withEffectivePlayPath(db.prepare("SELECT * FROM maps WHERE id = ? AND deleted_at IS NULL").get(req.params.id)); if (!map) return res.status(404).send("Map not found");
  const assignments = db.prepare("SELECT * FROM campus_map_cursus_sessions WHERE campus_map_id=? AND deleted_at IS NULL ORDER BY status, gateway_cursus_session_name").all(map.id);
  const sessions = db.prepare("SELECT * FROM gateway_cursus_session_cache WHERE status IN ('active','planned') ORDER BY cursus_name, cursus_session_name").all();
  const assignmentCount = assignments.filter((item) => item.status === "active").length;
  res.send(page(req, `Edit map · ${map.name}`, `<section class="grid two"><article class="card"><div class="section-heading"><div><h2>Map configuration</h2><p>Edit identity, routing, resources, and availability.</p></div>${badge(map.status)}</div>${mapForm(req, map)}<div class="danger-zone"><h2>Delete map</h2><p class="muted">Deletes future routing and ${assignmentCount} active assignment(s). Historical attendance and analytics remain intact.</p><form method="post" action="/maps/${map.id}/delete" onsubmit="return confirm('Delete ${h(map.name)}? This removes ${assignmentCount} cursus-session assignment(s). Connected users are not disconnected.');">${csrf(req)}<button class="danger">Delete ${h(map.name)}</button></form></div></article><article class="card"><div class="section-heading"><div><h2>Assigned cursus sessions</h2><p>Students choose a map when their session has multiple assignments.</p></div><span class="badge info">${fmtNumber(assignmentCount)} active</span></div><div class="table-wrap"><table><thead><tr><th>Session</th><th>Status</th><th>Action</th></tr></thead><tbody>${assignments.map((item) => `<tr><td><strong>${h(item.gateway_cursus_session_name)}</strong><small>${h(item.gateway_cursus_name)}</small></td><td>${badge(item.status)}</td><td><form method="post" action="/maps/${map.id}/cursus-sessions/${item.id}/delete">${csrf(req)}<button class="link-button">Remove</button></form></td></tr>`).join("") || `<tr><td colspan="3" class="empty">No sessions assigned. Students in this session use the default map.</td></tr>`}</tbody></table></div><form method="post" action="/maps/${map.id}/cursus-sessions" class="stack form-spaced">${csrf(req)}<label>Add session<select name="gateway_cursus_session_id" required><option value="">Select synced session</option>${sessions.map((session) => `<option value="${session.gateway_cursus_session_id}">${h(session.cursus_name)} · ${h(session.cursus_session_name)}</option>`).join("")}</select></label><button class="primary">Assign session</button></form></article></section>`));
});
app.post("/maps/:id", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  try {
    const playPath = validatePlayPath(req.body.play_path);
    const mapType = ["wam", "tmj", "remote_map_url", "room_redirect"].includes(req.body.map_type) ? req.body.map_type : "remote_map_url";
    const storedPlayPath = normalizeMapInputPlayPath({ playPath, mapType, mapUrl: req.body.map_url || "" });
    const transaction = db.transaction(() => {
      if (req.body.is_default) db.prepare("UPDATE maps SET is_default = 0").run();
      db.prepare(`UPDATE maps SET name=?, slug=?, url=?, play_path=?, map_type=?, map_url=?, wam_url=?, description=?, authentication_mandatory=?, is_default=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(req.body.name, req.body.slug, req.body.map_url || req.body.wam_url || storedPlayPath, storedPlayPath, mapType, req.body.map_url || null, req.body.wam_url || null, req.body.description, req.body.authentication_mandatory ? 1 : 0, req.body.is_default ? 1 : 0, req.body.status, req.params.id);
      if (req.body.is_default) db.prepare("INSERT INTO settings (key, value, type, category) VALUES ('START_ROOM_URL', ?, 'string', 'maps') ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(storedPlayPath);
    });
    transaction(); audit(req.admin.id, "UPDATE", "map", req.params.id); flash(req, "success", "Map updated.");
  } catch (error) { flash(req, "error", error.message || "Unable to update map."); }
  res.redirect(`/maps/${req.params.id}`);
});

app.post("/maps/:id/cursus-sessions", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  try {
    const map = db.prepare("SELECT id,status FROM maps WHERE id=?").get(req.params.id);
    if (!map || map.status !== "active") throw new Error("Only active maps can be assigned to sessions.");
    const session = db.prepare("SELECT * FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=?").get(req.body.gateway_cursus_session_id);
    if (!session) throw new Error("Sync this cursus session from Gateway before assigning it.");
    if (!["active", "planned"].includes(session.status)) throw new Error("Only active or planned cursus sessions can be assigned to maps.");
    const existing = db.prepare("SELECT id FROM campus_map_cursus_sessions WHERE gateway_cursus_session_id=? AND campus_map_id=? AND status='active' AND deleted_at IS NULL").get(session.gateway_cursus_session_id, map.id);
    if (existing) throw new Error("That cursus session is already assigned to this map.");
    db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id,gateway_cursus_id,gateway_cursus_session_id,gateway_cursus_name,gateway_cursus_session_name,status,created_by_user_id,updated_by_user_id)
      VALUES (?,?,?,?,?,'active',?,?)`).run(map.id, session.gateway_cursus_id, session.gateway_cursus_session_id, session.cursus_name, session.cursus_session_name, req.admin.id, req.admin.id);
    audit(req.admin.id, "ASSIGN", "map_cursus_session", `${map.id}:${session.gateway_cursus_session_id}`);
    flash(req, "success", "Cursus session assigned.");
  } catch (error) { flash(req, "error", error.code === "SQLITE_CONSTRAINT_UNIQUE" ? "That cursus session is already assigned to this map." : error.message); }
  res.redirect(`/maps/${req.params.id}`);
});
app.post("/maps/:id/delete", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  const result = deleteMap(req.params.id, { adminUserId: req.admin.id });
  if (result.error) {
    flash(req, "error", result.error === "DEFAULT_MAP_REQUIRED" ? "Cannot delete the only valid default map." : "Map not found.");
    return res.redirect(result.error === "MAP_NOT_FOUND" ? "/maps" : `/maps/${req.params.id}`);
  }
  flash(req, "success", `Map deleted. Removed ${result.assignmentsRemoved} assignment(s).`);
  res.redirect("/maps");
});
app.post("/maps/:id/cursus-sessions/:assignmentId/delete", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  db.prepare("UPDATE campus_map_cursus_sessions SET status='archived', deleted_at=CURRENT_TIMESTAMP, updated_by_user_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND campus_map_id=?").run(req.admin.id, req.params.assignmentId, req.params.id);
  audit(req.admin.id, "UNASSIGN", "map_cursus_session", req.params.assignmentId);
  flash(req, "success", "Cursus session assignment removed.");
  res.redirect(`/maps/${req.params.id}`);
});

app.get("/gateway", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER", "MAP_MANAGER"), (req, res) => {
  const config = gatewayConfig();
  const rows = db.prepare("SELECT * FROM gateway_cursus_session_cache ORDER BY synced_at DESC, cursus_name, cursus_session_name LIMIT 100").all();
  const cachedTotal = db.prepare("SELECT COUNT(*) count FROM gateway_cursus_session_cache").get().count;
  const counts = db.prepare("SELECT status, COUNT(*) count FROM gateway_cursus_session_cache GROUP BY status").all().reduce((acc, row) => ({ ...acc, [row.status]: row.count }), {});
  const gatewayMeta = {
    testStatus: getSettingValue("GATEWAY_LAST_TEST_STATUS", "not tested"),
    testMessage: getSettingValue("GATEWAY_LAST_TEST_MESSAGE", "No connection test has been run."),
    testedAt: getSettingValue("GATEWAY_LAST_TESTED_AT", ""),
    syncStatus: getSettingValue("GATEWAY_LAST_SYNC_STATUS", "not synced"),
    syncMessage: getSettingValue("GATEWAY_LAST_SYNC_MESSAGE", "No synchronization has been run."),
    syncedAt: getSettingValue("GATEWAY_LAST_SYNCED_AT", "")
  };
  res.send(page(req, "1122 Gateway", `<section class="grid two"><article class="card"><h2>Gateway integration</h2><dl class="detail-list"><dt>Integration</dt><dd>${badge(config.status)}</dd><dt>Last test</dt><dd>${badge(gatewayMeta.testStatus)} ${h(gatewayMeta.testedAt || "—")}<small>${h(gatewayMeta.testMessage)}</small></dd><dt>Last sync</dt><dd>${badge(gatewayMeta.syncStatus)} ${h(gatewayMeta.syncedAt || "—")}<small>${h(gatewayMeta.syncMessage)}</small></dd><dt>Cached sessions</dt><dd>${fmtNumber(cachedTotal)} total · ${fmtNumber(counts.active)} active · ${fmtNumber(counts.planned)} planned · ${fmtNumber(counts.archived)} archived</dd></dl><form method="post" action="/gateway" class="stack">${csrf(req)}<label>Status<select name="status"><option value="enabled"${selected(config.status, "enabled")}>enabled</option><option value="disabled"${selected(config.status, "disabled")}>disabled</option></select></label><label>Gateway Base URL<input name="gateway_base_url" value="${h(config.gateway_base_url)}" placeholder="http://host.docker.internal:3001"></label><label>OAuth Token URL<input name="token_url" value="${h(config.token_url)}"></label><label>OAuth Client ID<input name="client_id" value="${h(config.client_id)}"></label><label>OAuth Client Secret<input type="password" name="client_secret" placeholder="${config.client_secret ? "Stored — leave blank to keep" : "Required when enabled"}"></label><label>Token auth method<select name="token_endpoint_auth_method"><option value="client_secret_post"${selected(config.token_endpoint_auth_method, "client_secret_post")}>client_secret_post</option><option value="client_secret_basic"${selected(config.token_endpoint_auth_method, "client_secret_basic")}>client_secret_basic</option></select></label><label>Scopes<input name="scopes" value="${h(config.scopes)}"></label><p class="muted">Use a dedicated P2P OAuth service application with the cursus.read.any scope and permission. Do not use the learner-login OAuth client.</p><button class="primary">Save configuration</button></form><form method="post" action="/gateway/test">${csrf(req)}<button>Test connection</button></form><form method="post" action="/gateway/sync">${csrf(req)}<button>Sync cursus sessions</button></form></article><article class="card"><h2>Cached cursus sessions</h2><div class="table-wrap"><table><thead><tr><th>Cursus</th><th>Session</th><th>Status</th><th>Synced</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${h(row.cursus_name)}</td><td>${h(row.cursus_session_name)}</td><td>${badge(row.status)}</td><td>${h(row.synced_at)}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">No sessions synced yet.</td></tr>`}</tbody></table></div></article></section>`));
});
app.post("/gateway", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), verifyCsrf, (req, res) => {
  upsertSettingValue("GATEWAY_STATUS", req.body.status === "enabled" ? "enabled" : "disabled", "string", "integrations");
  upsertSettingValue("GATEWAY_BASE_URL", String(req.body.gateway_base_url || "").replace(/\/$/, ""), "url", "integrations");
  upsertSettingValue("GATEWAY_TOKEN_URL", req.body.token_url, "url", "integrations");
  upsertSettingValue("GATEWAY_CLIENT_ID", req.body.client_id, "string", "integrations");
  upsertSettingValue("GATEWAY_CLIENT_SECRET", req.body.client_secret, "string", "integrations", true);
  upsertSettingValue("GATEWAY_TOKEN_AUTH_METHOD", ["client_secret_post", "client_secret_basic"].includes(req.body.token_endpoint_auth_method) ? req.body.token_endpoint_auth_method : "client_secret_post", "string", "integrations");
  upsertSettingValue("GATEWAY_SCOPES", req.body.scopes || "cursus.read.any", "string", "integrations");
  clearGatewayTokenCache();
  audit(req.admin.id, "UPDATE", "gateway_integration", "1122");
  flash(req, "success", "Gateway integration saved.");
  res.redirect("/gateway");
});
app.post("/gateway/test", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER", "MAP_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    const data = await fetchGatewayCursusSessions();
    const count = data.sessions.length;
    const message = `Gateway connection succeeded. ${count} active or planned cursus ${count === 1 ? "session is" : "sessions are"} accessible.`;
    upsertSettingValue("GATEWAY_LAST_TEST_STATUS", "success", "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_TEST_MESSAGE", message, "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_TESTED_AT", new Date().toISOString(), "string", "integrations");
    flash(req, "success", message);
  } catch (error) {
    const message = sanitizeGatewayErrorMessage(error.message);
    upsertSettingValue("GATEWAY_LAST_TEST_STATUS", "failed", "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_TEST_MESSAGE", message, "string", "integrations");
    upsertSettingValue("GATEWAY_LAST_TESTED_AT", new Date().toISOString(), "string", "integrations");
    flash(req, "error", `Gateway connection failed: ${message}`);
  }
  res.redirect("/gateway");
});
app.post("/gateway/sync", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER", "MAP_MANAGER"), verifyCsrf, async (req, res) => {
  try {
    const summary = await runGatewayCursusSessionSync({ adminUserId: req.admin.id, source: "manual" });
    flash(req, summary.skipped ? "error" : "success", summary.message || summary.reason);
  } catch (error) {
    flash(req, "error", `Gateway sync failed: ${sanitizeGatewayErrorMessage(error.message)}`);
  }
  res.redirect("/gateway");
});

app.get("/api/map", requireAdminApiToken, async (req, res) => {
  res.set("Cache-Control", "no-store");
  let sessionId = req.query.primary_cursus_session_id || req.get("x-user-cursus-session-id") || "";
  const userId = req.query.userId || req.get("x-user-id") || "";
  const authenticatedUser = String(req.get("x-user-authenticated") || "").toLowerCase() === "true";
  if (!sessionId && req.query.accessToken) {
    try {
      const config = gatewayConfig();
      if (config.gateway_base_url) {
        const response = await fetch(`${config.gateway_base_url.replace(/\/$/, "")}/v1/oauth/userinfo`, {
          headers: { accept: "application/json", authorization: `Bearer ${req.query.accessToken}` }
        });
        const userinfo = await response.json().catch(() => ({}));
        if (response.ok) sessionId = userinfo.primary_cursus_session_id || "";
      }
    } catch (error) {
      console.warn("campus_map_userinfo_failed", { userId, message: sanitizeGatewayErrorMessage(error.message) });
    }
  }
  if (authenticatedUser && !sessionId && process.env.ALLOW_DEFAULT_MAP_WITHOUT_CURSUS !== "true") {
    console.warn("campus_map_resolution_rejected", { userId, reason: "missing_cursus_session" });
    return res.status(409).json({
      status: "error",
      type: "error",
      code: "CURSUS_SESSION_REQUIRED",
      title: "Campus assignment unavailable",
      subtitle: "Your cursus session could not be determined.",
      details: "Sign out and sign in again. If the problem continues, contact a 1122 platform administrator."
    });
  }
  const resolution = resolveAuthenticatedMaps({ cursusSessionId: sessionId, userId });
  if (resolution.mode === "error") return res.status(503).json({ error: "CAMPUS_MAP_UNAVAILABLE" });
  const requestedPath = (() => { try { return new URL(String(req.query.playUri || ""), "https://play.1122.localhost").pathname; } catch { return ""; } })();
  if (resolution.mode === "selection") {
    const selected = resolution.internalMaps.find((map) => requestedPath && requestedPath === map.play_path);
    if (selected) return res.json(mapPayload(selected, selected));
    if (requestedPath && requestedPath !== "/") return res.json({ redirectUrl: publicPlayUrl("/") });
    return res.json({ mode: "selection", fallbackUsed: false, maps: resolution.maps });
  }
  const expected = { map: resolution.internalMap, assignment: resolution.assignment };
  if (requestedPath === "/" || (requestedPath && requestedPath !== expected.map.play_path)) {
    return res.json({ redirectUrl: publicPlayUrl(expected.map.play_path) });
  }
  return res.json(mapPayload(expected.map, expected.assignment));
});

app.get("/api/campus/maps/me", requireAdminApiToken, (req, res) => {
  const resolution = resolveAuthenticatedMaps({
    cursusSessionId: req.query.primary_cursus_session_id || req.get("x-user-cursus-session-id") || "",
    userId: req.query.userId || req.get("x-user-id") || ""
  });
  if (resolution.mode === "error") return res.status(503).json({ error: "CAMPUS_MAP_UNAVAILABLE" });
  if (resolution.mode === "selection") return res.json({ mode: "selection", fallbackUsed: false, maps: resolution.maps });
  return res.json({ mode: resolution.mode, fallbackUsed: resolution.fallbackUsed, reason: resolution.reason, map: resolution.map });
});

app.post("/api/campus/map-selection", requireAdminApiToken, (req, res) => {
  try {
    if (typeof req.body?.mapId !== "string" && typeof req.body?.mapId !== "number") return res.status(400).json({ error: "MAP_ID_REQUIRED" });
    if (/^https?:\/\//i.test(String(req.body.mapId))) return res.status(400).json({ error: "MAP_ID_REQUIRED" });
    const selected = validateSelectedMap({
      cursusSessionId: req.body.primary_cursus_session_id || req.get("x-user-cursus-session-id") || "",
      mapId: req.body.mapId,
      userId: req.body.userId || req.get("x-user-id") || ""
    });
    res.json({ redirectUrl: publicPlayUrl(selected.play_path), map: safeMap(selected) });
  } catch (error) {
    res.status(error.status || 403).json({ error: error.message || "MAP_SELECTION_FORBIDDEN" });
  }
});

app.get("/api/admin/maps", requireAdminApiToken, (req, res) => res.json({ maps: db.prepare("SELECT * FROM maps WHERE deleted_at IS NULL ORDER BY is_default DESC, priority ASC, name").all().map(withEffectivePlayPath) }));
app.post("/api/admin/maps", requireAdminApiToken, (req, res) => {
  try {
    const body = req.body || {};
    const playPath = validatePlayPath(body.play_path);
    const mapType = body.map_type || "remote_map_url";
    const storedPlayPath = normalizeMapInputPlayPath({ playPath, mapType, mapUrl: body.map_url || "" });
    const result = db.prepare(`INSERT INTO maps (name,slug,url,play_path,map_type,map_url,wam_url,status,authentication_mandatory,is_default,priority,description,metadata_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(body.name, body.slug, body.map_url || body.wam_url || storedPlayPath, storedPlayPath, mapType, body.map_url || null, body.wam_url || null, body.status || "draft", body.authentication_mandatory === false ? 0 : 1, body.is_default ? 1 : 0, body.priority || 100, body.description || null, body.metadata_json ? JSON.stringify(body.metadata_json) : null);
    res.status(201).json(withEffectivePlayPath(db.prepare("SELECT * FROM maps WHERE id=?").get(result.lastInsertRowid)));
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get("/api/admin/maps/:id", requireAdminApiToken, (req, res) => {
  const map = withEffectivePlayPath(db.prepare("SELECT * FROM maps WHERE id=? AND deleted_at IS NULL").get(req.params.id));
  return map ? res.json(map) : res.sendStatus(404);
});
app.patch("/api/admin/maps/:id", requireAdminApiToken, (req, res) => {
  const current = db.prepare("SELECT * FROM maps WHERE id=? AND deleted_at IS NULL").get(req.params.id);
  if (!current) return res.sendStatus(404);
  const body = req.body || {};
  const mapType = body.map_type ?? current.map_type;
  const playPath = body.play_path ? validatePlayPath(body.play_path) : current.play_path;
  const mapUrl = body.map_url ?? current.map_url;
  const storedPlayPath = normalizeMapInputPlayPath({ playPath, mapType, mapUrl });
  db.prepare(`UPDATE maps SET name=?,slug=?,url=?,play_path=?,map_type=?,map_url=?,wam_url=?,status=?,authentication_mandatory=?,is_default=?,priority=?,description=?,metadata_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(body.name ?? current.name, body.slug ?? current.slug, body.map_url ?? body.wam_url ?? current.url, storedPlayPath, mapType, mapUrl, body.wam_url ?? current.wam_url, body.status ?? current.status, body.authentication_mandatory === undefined ? current.authentication_mandatory : body.authentication_mandatory ? 1 : 0, body.is_default === undefined ? current.is_default : body.is_default ? 1 : 0, body.priority ?? current.priority, body.description ?? current.description, body.metadata_json ? JSON.stringify(body.metadata_json) : current.metadata_json, req.params.id);
  res.json(withEffectivePlayPath(db.prepare("SELECT * FROM maps WHERE id=?").get(req.params.id)));
});
app.delete("/api/admin/maps/:id", requireAdminApiToken, (req, res) => {
  const result = deleteMap(req.params.id, { adminUserId: null });
  if (result.error === "MAP_NOT_FOUND") return res.status(404).json({ error: result.error });
  if (result.error) return res.status(409).json({ error: result.error });
  res.json(result);
});
app.get("/api/admin/maps/:id/cursus-sessions", requireAdminApiToken, (req, res) => res.json({ assignments: db.prepare("SELECT * FROM campus_map_cursus_sessions WHERE campus_map_id=? AND deleted_at IS NULL").all(req.params.id) }));
app.post("/api/admin/maps/:id/cursus-sessions", requireAdminApiToken, (req, res) => {
  try {
    const body = req.body || {};
    const map = db.prepare("SELECT id,status FROM maps WHERE id=? AND deleted_at IS NULL").get(req.params.id);
    if (!map || map.status !== "active") throw new Error("INACTIVE_MAP");
    const session = db.prepare("SELECT * FROM gateway_cursus_session_cache WHERE gateway_cursus_session_id=?").get(body.gateway_cursus_session_id);
    if (!session) throw new Error("SESSION_NOT_SYNCED");
    if (!["active", "planned"].includes(session.status)) throw new Error("SESSION_NOT_SELECTABLE");
    const existing = db.prepare("SELECT id FROM campus_map_cursus_sessions WHERE gateway_cursus_session_id=? AND campus_map_id=? AND status='active' AND deleted_at IS NULL").get(session.gateway_cursus_session_id, req.params.id);
    if (existing) throw new Error("SESSION_ALREADY_ASSIGNED");
    const result = db.prepare(`INSERT INTO campus_map_cursus_sessions (campus_map_id,gateway_cursus_id,gateway_cursus_session_id,gateway_cursus_name,gateway_cursus_session_name,status,priority)
      VALUES (?,?,?,?,?,'active',?)`).run(req.params.id, session.gateway_cursus_id, session.gateway_cursus_session_id, session.cursus_name, session.cursus_session_name, body.priority || 100);
    res.status(201).json(db.prepare("SELECT * FROM campus_map_cursus_sessions WHERE id=?").get(result.lastInsertRowid));
  } catch (error) { res.status(400).json({ error: error.code === "SQLITE_CONSTRAINT_UNIQUE" ? "SESSION_ALREADY_ASSIGNED" : error.message }); }
});
app.delete("/api/admin/maps/:id/cursus-sessions/:assignmentId", requireAdminApiToken, (req, res) => {
  db.prepare("UPDATE campus_map_cursus_sessions SET status='archived', deleted_at=CURRENT_TIMESTAMP WHERE id=? AND campus_map_id=?").run(req.params.assignmentId, req.params.id);
  res.sendStatus(204);
});
app.get("/api/admin/gateway/test", requireAdminApiToken, async (_req, res) => {
  try { const data = await fetchGatewayCursusSessions(); res.json({ status: "success", count: data.sessions.length }); } catch (error) { res.status(502).json({ status: "failed", error: sanitizeGatewayErrorMessage(error.message) }); }
});
app.get("/api/admin/gateway/cursus-sessions", requireAdminApiToken, (req, res) => {
  const status = req.query.status || "active";
  res.json({ sessions: db.prepare("SELECT * FROM gateway_cursus_session_cache WHERE status=? ORDER BY cursus_name,cursus_session_name").all(status) });
});
app.patch("/api/admin/gateway/config", requireAdminApiToken, (req, res) => {
  const keys = {
    gateway_base_url: "GATEWAY_BASE_URL",
    token_url: "GATEWAY_TOKEN_URL",
    client_id: "GATEWAY_CLIENT_ID",
    client_secret: "GATEWAY_CLIENT_SECRET",
    token_endpoint_auth_method: "GATEWAY_TOKEN_AUTH_METHOD",
    scopes: "GATEWAY_SCOPES",
    status: "GATEWAY_STATUS"
  };
  for (const [key, setting] of Object.entries(keys)) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
      upsertSettingValue(setting, req.body[key], "string", "integrations", key === "client_secret");
    }
  }
  clearGatewayTokenCache();
  res.json({ status: "ok" });
});

app.get("/oauth", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => {
  const config = getOAuthConfig() || {};
  const presets = JSON.stringify(oauthPresets()).replace(/</g, "\\u003c");
  res.send(page(req, "1122 Intranet OAuth", `<section class="card"><div class="section-heading"><div><h2>Client-facing login</h2><p>Configure the OAuth client created in 1122 Gateway. This does not affect admin login.</p></div>${badge(config.enabled ? "active" : "inactive")}</div><form id="oauth-config-form" method="post" action="/oauth" class="form-grid">${csrf(req)}<label class="check span-2"><input type="checkbox" name="enabled"${checked(config.enabled)}> Enable 1122 Intranet login</label><label class="span-2">Environment preset<select name="environment_preset" onchange="applyOAuthPreset(this.value)"><option value="custom"${selected(config.environment_preset || "custom", "custom")}>Custom</option><option value="local_host_gateway"${selected(config.environment_preset, "local_host_gateway")}>Local host gateway</option><option value="shared_docker"${selected(config.environment_preset, "shared_docker")}>Shared Docker network</option><option value="production"${selected(config.environment_preset, "production")}>Production</option></select></label><label>Client ID<input name="client_id" value="${h(config.client_id || "")}"></label><label>Client secret<input type="password" name="client_secret" placeholder="${config.has_client_secret ? "Stored — leave blank to keep" : "Required when enabled"}"></label><p class="muted span-2">Changing the Client ID requires the matching new client secret. Saves with a changed Client ID and a blank secret are blocked.</p><label>Token authentication<select name="token_endpoint_auth_method"><option value="client_secret_post"${selected(config.token_endpoint_auth_method || "client_secret_post", "client_secret_post")}>client_secret_post</option><option value="client_secret_basic"${selected(config.token_endpoint_auth_method, "client_secret_basic")}>client_secret_basic</option><option value="none"${selected(config.token_endpoint_auth_method, "none")}>none (public client)</option></select></label><label>Authorization URL<input type="url" name="authorization_url" value="${h(config.authorization_url || "")}"></label><label>Token URL<input type="url" name="token_url" value="${h(config.token_url || "")}"></label><label>User info URL<input type="url" name="user_info_url" value="${h(config.user_info_url || "")}"></label><label>Redirect URI<input type="url" name="redirect_uri" value="${h(config.redirect_uri || "")}"></label><label>Scopes<input name="scopes" value="${h(config.scopes || "openid profile email cursus")}"><small class="field-help">The cursus scope is required for cursus-session map routing.</small></label><label>Public campus domain<input name="public_domain" value="${h(config.public_domain || "")}"></label><label>Session domain<input name="session_domain" value="${h(config.session_domain || "")}"></label><label>Session secret<input type="password" name="session_secret" placeholder="Stored — leave blank to keep"></label><label class="check"><input type="checkbox" name="session_secure"${checked(config.session_secure)}> Secure session cookie</label><label>Login page title<input name="login_page_title" value="${h(config.login_page_title || "1122 Virtual Campus")}"></label><label>Login button label<input name="login_button_label" value="${h(config.login_button_label || "Login with 1122 Intranet")}"></label><div class="span-2"><button class="primary">Save OAuth configuration</button><p class="muted">Presets fill editable values. Secrets are encrypted at rest and never displayed. Saved values are published to oauth-guard immediately.</p></div></form><script>const oauthPresets=${presets};function applyOAuthPreset(name){const preset=oauthPresets[name];if(!preset)return;const form=document.getElementById('oauth-config-form');for(const [key,value] of Object.entries(preset)){const field=form.elements[key];if(!field)continue;if(field.type==='checkbox')field.checked=Boolean(value);else field.value=value;}}</script></section>`));
});
app.post("/oauth", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), verifyCsrf, (req, res) => {
  const current = db.prepare("SELECT client_id, client_secret_encrypted, session_secret_encrypted FROM oauth_client_config WHERE id=1").get();
  const authMethod = ["client_secret_post", "client_secret_basic", "none"].includes(req.body.token_endpoint_auth_method) ? req.body.token_endpoint_auth_method : "client_secret_post";
  const clientId = String(req.body.client_id || "").trim();
  if (authMethod !== "none" && current.client_secret_encrypted && clientId !== String(current.client_id || "").trim() && !req.body.client_secret) {
    flash(req, "error", "Client ID was not changed. Enter the matching new client secret when changing the Client ID."); return res.redirect("/oauth");
  }
  if (req.body.enabled && (!clientId || (authMethod !== "none" && !req.body.client_secret && !current.client_secret_encrypted) || !req.body.authorization_url || !req.body.token_url || !req.body.user_info_url || !req.body.redirect_uri)) {
    flash(req, "error", "Client ID, client secret, OAuth endpoints, and redirect URI are required before OAuth can be enabled."); return res.redirect("/oauth");
  }
  const preset = ["custom", ...Object.keys(oauthPresets())].includes(req.body.environment_preset) ? req.body.environment_preset : "custom";
  db.prepare(`UPDATE oauth_client_config SET enabled=?, client_id=?, client_secret_encrypted=?, token_endpoint_auth_method=?, authorization_url=?, token_url=?, user_info_url=?, redirect_uri=?, scopes=?, public_domain=?, session_secret_encrypted=?, session_domain=?, session_secure=?, login_page_title=?, login_button_label=?, environment_preset=?, updated_at=CURRENT_TIMESTAMP WHERE id=1`)
    .run(req.body.enabled ? 1 : 0, clientId, req.body.client_secret ? encrypt(req.body.client_secret) : current.client_secret_encrypted, authMethod, req.body.authorization_url, req.body.token_url, req.body.user_info_url, req.body.redirect_uri, learnerOAuthScopes(req.body.scopes), req.body.public_domain, req.body.session_secret ? encrypt(req.body.session_secret) : current.session_secret_encrypted, req.body.session_domain, req.body.session_secure ? 1 : 0, req.body.login_page_title, req.body.login_button_label, preset);
  exportOAuthConfig(); audit(req.admin.id, "UPDATE", "oauth_client_config", 1); flash(req, "success", "OAuth configuration saved and published to oauth-guard."); res.redirect("/oauth");
});

app.get("/settings", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => {
  const settings = db.prepare("SELECT * FROM settings ORDER BY category, key").all();
  res.send(page(req, "1122 Campus settings", `<section class="card"><div class="section-heading"><div><h2>Platform configuration</h2><p>General, map, communications, video, security, monitoring and advanced settings.</p></div><a class="button" href="/settings/new">Add setting</a></div><div class="table-wrap"><table><thead><tr><th>Key</th><th>Value</th><th>Category</th><th>Type</th><th></th></tr></thead><tbody>${settings.map((setting) => `<tr><td><code>${h(setting.key)}</code></td><td>${setting.is_secret ? "••••••••" : h(setting.value)}</td><td>${h(setting.category)}</td><td>${h(setting.type)}</td><td><a href="/settings/${setting.id}">Edit</a></td></tr>`).join("")}</tbody></table></div></section>`));
});
app.get("/settings/new", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => res.send(page(req, "Add setting", settingForm(req, { type: "string", category: "advanced" }, "/settings"))));
app.get("/settings/:id", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => { const setting = db.prepare("SELECT * FROM settings WHERE id=?").get(req.params.id); if (!setting) return res.status(404).send("Setting not found"); res.send(page(req, "Edit setting", settingForm(req, setting, `/settings/${setting.id}`))); });
function settingForm(req, setting, action) { return `<section class="card narrow"><form method="post" action="${action}" class="stack">${csrf(req)}<label>Key<input name="key" value="${h(setting.key || "")}" pattern="[A-Z0-9_]+" required></label><label>Value<input name="value" type="${setting.is_secret ? "password" : "text"}" value="${setting.is_secret ? "" : h(setting.value || "")}" placeholder="${setting.is_secret ? "Stored — leave blank to keep" : ""}"></label><label>Type<select name="type">${["string", "boolean", "number", "json", "url"].map((type) => `<option${selected(setting.type, type)}>${type}</option>`).join("")}</select></label><label>Category<select name="category">${["general", "maps", "video", "chat", "security", "integrations", "monitoring", "advanced"].map((category) => `<option${selected(setting.category, category)}>${category}</option>`).join("")}</select></label><label class="check"><input type="checkbox" name="is_secret"${checked(setting.is_secret)}> Sensitive value</label><button class="primary">Save setting</button></form></section>`; }
function saveSetting(req, id) { const existing = id ? db.prepare("SELECT value,is_secret FROM settings WHERE id=?").get(id) : null; let value = req.body.value; if (req.body.is_secret) value = !value && existing?.is_secret ? existing.value : encrypt(value); if (id) db.prepare("UPDATE settings SET key=?,value=?,type=?,category=?,is_secret=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.body.key, value, req.body.type, req.body.category, req.body.is_secret ? 1 : 0, id); else db.prepare("INSERT INTO settings (key,value,type,category,is_secret) VALUES (?,?,?,?,?)").run(req.body.key, value, req.body.type, req.body.category, req.body.is_secret ? 1 : 0); audit(req.admin.id, id ? "UPDATE" : "CREATE", "setting", id || req.body.key); }
app.post("/settings", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), verifyCsrf, (req, res) => { try { saveSetting(req); flash(req, "success", "Setting created."); } catch { flash(req, "error", "Setting key already exists."); } res.redirect("/settings"); });
app.post("/settings/:id", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), verifyCsrf, (req, res) => { saveSetting(req, req.params.id); flash(req, "success", "Setting updated."); res.redirect("/settings"); });

app.get("/audit-logs", requireRoles("CAMPUS_ADMIN"), (req, res) => {
  const logs = db.prepare("SELECT audit_logs.*, admin_users.email admin_email FROM audit_logs LEFT JOIN admin_users ON admin_users.id=audit_logs.admin_user_id ORDER BY audit_logs.id DESC LIMIT 250").all();
  res.send(page(req, "Audit logs", `<section class="card"><div class="table-wrap"><table><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Entity</th></tr></thead><tbody>${logs.map((log) => `<tr><td>${h(log.created_at)}</td><td>${h(log.admin_email || "System")}</td><td><strong>${h(log.action)}</strong></td><td>${h(log.entity_type)} ${h(log.entity_id || "")}</td></tr>`).join("")}</tbody></table></div></section>`));
});

// Read current access status on every forward-auth request, including websocket upgrades.
app.get("/internal/campus-users/:providerId/status", (req, res) => {
  if (!process.env.ADMIN_INTERNAL_TOKEN || req.get("x-admin-internal-token") !== process.env.ADMIN_INTERNAL_TOKEN) return res.sendStatus(403);
  const user = db.prepare("SELECT status FROM campus_users WHERE provider_user_id=?").get(req.params.providerId);
  if (!user) return res.sendStatus(404);
  res.json({ status: user.status });
});

// Private endpoint used only by oauth-guard on the Docker network.
app.post("/internal/campus-users/upsert", (req, res) => {
  if (!process.env.ADMIN_INTERNAL_TOKEN || req.get("x-admin-internal-token") !== process.env.ADMIN_INTERNAL_TOKEN) return res.sendStatus(403);
  const profile = req.body || {};
  const providerId = String(profile.id || profile.sub || profile.user_id || "");
  if (!providerId) return res.status(400).json({ error: "provider user id is required" });
  db.prepare(`INSERT INTO campus_users (provider_user_id,email,full_name,photo_url,status,last_login_at,raw_profile_json)
    VALUES (?,?,?,?, 'active',CURRENT_TIMESTAMP,?) ON CONFLICT(provider_user_id) DO UPDATE SET
    email=excluded.email,full_name=excluded.full_name,photo_url=excluded.photo_url,last_login_at=CURRENT_TIMESTAMP,
    raw_profile_json=excluded.raw_profile_json,updated_at=CURRENT_TIMESTAMP`)
    .run(providerId, profile.email || null, profile.name || profile.full_name || null, profile.picture || profile.photo_url || null, JSON.stringify(profile));
  const user = db.prepare("SELECT id,status FROM campus_users WHERE provider_user_id=?").get(providerId);
  audit(null, "OAUTH_LOGIN", "campus_user", user.id, { provider_user_id: providerId });
  res.json(user);
});

app.use((error, req, res, _next) => {
  console.error(error);
  res.status(500).send(page(req, "Something went wrong", `<section class="card"><img class="error-logo" src="/public/1122-logo.png" alt="1122"><h2>1122 Virtual Campus Admin</h2><p>We could not complete that request. Try again or contact a platform administrator.</p></section>`));
});

if (require.main === module) app.listen(port, "0.0.0.0", () => console.log(`1122 Virtual Campus Admin listening on ${port}`));
module.exports = Object.assign(app, {
  clearGatewayTokenCache,
  fetchGatewayCursusSessions,
  getGatewayServiceToken,
  resolveAuthenticatedMaps,
  syncGatewayCursusSessions,
  deleteMap,
  validateGatewayCursusSessionsResponse,
  _gatewayTokenCache: () => gatewayTokenCache
});
