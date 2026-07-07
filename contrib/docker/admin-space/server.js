const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const path = require("path");
const { db, encrypt, audit, getOAuthConfig, exportOAuthConfig } = require("./db");

require("./seeders/001-default-admin")(db);
require("./seeders/002-default-settings")(db, encrypt);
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
function oauthPresets() {
  const sharedBase = String(process.env.P2P_OAUTH_SHARED_BASE_URL || `http://${process.env.P2P_OAUTH_SERVICE_HOST || "p2p-gateway"}:${process.env.P2P_OAUTH_SERVICE_PORT || "3000"}`).replace(/\/$/, "");
  const productionBase = String(process.env.P2P_OAUTH_PRODUCTION_BASE_URL || "https://api.1122.ae").replace(/\/$/, "");
  return {
    local_host_gateway: { token_endpoint_auth_method: "client_secret_post", authorization_url: "http://host.docker.internal:3001/v1/oauth/authorize", token_url: "http://host.docker.internal:3001/v1/oauth/token", user_info_url: "http://host.docker.internal:3001/v1/oauth/userinfo", redirect_uri: "https://play.1122.localhost/oauth/callback", scopes: "openid profile email", public_domain: "play.1122.localhost", session_domain: ".1122.localhost", session_secure: true },
    shared_docker: { token_endpoint_auth_method: "client_secret_post", authorization_url: `${sharedBase}/v1/oauth/authorize`, token_url: `${sharedBase}/v1/oauth/token`, user_info_url: `${sharedBase}/v1/oauth/userinfo`, redirect_uri: "https://play.1122.localhost/oauth/callback", scopes: "openid profile email", public_domain: "play.1122.localhost", session_domain: ".1122.localhost", session_secure: true },
    production: { token_endpoint_auth_method: "client_secret_post", authorization_url: `${productionBase}/v1/oauth/authorize`, token_url: `${productionBase}/v1/oauth/token`, user_info_url: `${productionBase}/v1/oauth/userinfo`, redirect_uri: "https://play.1122.ae/oauth/callback", scopes: "openid profile email", public_domain: "play.1122.ae", session_domain: ".1122.ae", session_secure: true }
  };
}
function navLink(req, href, label, icon) { return `<a class="nav-link${req.path === href ? " active" : ""}" href="${href}"><span>${icon}</span>${label}</a>`; }
function page(req, title, content) {
  const admin = req.admin;
  const flash = takeFlash(req);
  const navigation = admin ? `<aside class="sidebar">
    <a href="/" class="brand"><img src="/public/1122-logo.png" alt="1122"><span>1122 Virtual Campus<small>Admin Space</small></span></a>
    <nav>${navLink(req, "/", "Dashboard", "◫")}${navLink(req, "/campus-users", "Campus users", "◎")}${navLink(req, "/admin-users", "Admin users", "♙")}${navLink(req, "/maps", "Maps", "◇")}${navLink(req, "/oauth", "Intranet OAuth", "↗")}${navLink(req, "/settings", "Campus settings", "⚙")}${navLink(req, "/audit-logs", "Audit logs", "≡")}</nav>
    <div class="sidebar-user"><strong>${h(admin.full_name)}</strong><small>${h(admin.role)}</small><form method="post" action="/logout">${csrf(req)}<button class="link-button">Log out</button></form></div>
  </aside>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · 1122 Virtual Campus Admin</title><meta name="description" content="1122 Virtual Campus Admin"><link rel="icon" href="/public/favicon.png"><link rel="stylesheet" href="/public/admin.css"></head><body class="${admin ? "admin-shell" : "login-shell"}">${navigation}<main class="${admin ? "main" : "login-main"}">${admin ? `<header class="topbar"><div><p class="eyebrow">1122 ADMIN SPACE</p><h1>${h(title)}</h1></div><a class="visit" href="${h(process.env.CAMPUS_URL || "https://play.1122.localhost")}" target="_blank" rel="noreferrer">Open campus ↗</a></header>` : ""}${flash ? `<div class="flash ${h(flash.type)}">${h(flash.message)}</div>` : ""}${content}</main></body></html>`;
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
  res.send(page(req, "Change password", `<section class="card narrow"><h2>Set a new administrator password</h2><p class="muted">The seeded password is temporary. Choose a unique password with at least 12 characters.</p><form method="post" action="/change-password" class="stack" style="margin-top:20px">${csrf(req)}<label>Current password<input type="password" name="current_password" required></label><label>New password<input type="password" name="new_password" minlength="12" required></label><label>Confirm new password<input type="password" name="confirm_password" minlength="12" required></label><button class="primary">Update password</button></form></section>`));
});
app.post("/change-password", requireAuth, verifyCsrf, (req, res) => {
  const user = db.prepare("SELECT password_hash FROM admin_users WHERE id=?").get(req.admin.id);
  if (!bcrypt.compareSync(String(req.body.current_password || ""), user.password_hash) || req.body.new_password !== req.body.confirm_password || String(req.body.new_password || "").length < 12) {
    flash(req, "error", "Check the current password and make sure the new passwords match."); return res.redirect("/change-password");
  }
  db.prepare("UPDATE admin_users SET password_hash=?, must_change_password=0, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(bcrypt.hashSync(req.body.new_password, 12), req.admin.id);
  audit(req.admin.id, "CHANGE_PASSWORD", "admin_user", req.admin.id); flash(req, "success", "Password updated."); res.redirect("/");
});

app.use((req, res, next) => req.path.startsWith("/internal/") ? next() : requireAuth(req, res, next));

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
  res.send(page(req, "Campus user profile", `<section class="grid two"><article class="card"><h2>${h(user.full_name || "Unnamed user")}</h2>${user.photo_url ? `<img src="${h(user.photo_url)}" alt="" style="width:80px;height:80px;border-radius:50%;object-fit:cover">` : ""}<div class="status-row"><span>Email</span><strong>${h(user.email || "—")}</strong></div><div class="status-row"><span>Provider user ID</span><code>${h(user.provider_user_id)}</code></div><div class="status-row"><span>Status</span>${badge(user.status)}</div><div class="status-row"><span>Last login</span><span>${h(user.last_login_at || "Never")}</span></div></article><article class="card"><h2>OAuth profile data</h2><pre style="white-space:pre-wrap;word-break:break-word;font-size:12px">${h(profile)}</pre></article></section>`));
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

app.get("/maps", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), (req, res) => {
  const maps = db.prepare("SELECT * FROM maps ORDER BY is_default DESC, name").all();
  res.send(page(req, "Map management", `<section class="grid admin-grid"><article class="card"><h2>Campus maps</h2><div class="table-wrap"><table><thead><tr><th>Name</th><th>URL</th><th>Default</th><th>Status</th><th></th></tr></thead><tbody>${maps.map((map) => `<tr><td><strong>${h(map.name)}</strong><small>${h(map.description || "")}</small></td><td><code>${h(map.url)}</code></td><td>${map.is_default ? "Yes" : "—"}</td><td>${badge(map.status)}</td><td><a href="/maps/${map.id}">Edit</a></td></tr>`).join("") || `<tr><td colspan="5" class="empty">No maps configured.</td></tr>`}</tbody></table></div><p class="muted">Map storage health: <a href="${h(process.env.MAP_STORAGE_HEALTH_URL || "https://map-storage.1122.localhost")}" target="_blank">check endpoint ↗</a></p></article><article class="card"><h2>Add map</h2><form method="post" action="/maps" class="stack">${csrf(req)}<label>Name<input name="name" required></label><label>Map URL<input type="url" name="url" required></label><label>Description<textarea name="description"></textarea></label><label class="check"><input type="checkbox" name="is_default"> Default start room</label><button class="primary">Add map</button></form></article></section>`));
});
app.post("/maps", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  const transaction = db.transaction(() => {
    if (req.body.is_default) db.prepare("UPDATE maps SET is_default = 0").run();
    const result = db.prepare("INSERT INTO maps (name, url, description, is_default, status) VALUES (?, ?, ?, ?, 'active')").run(req.body.name, req.body.url, req.body.description, req.body.is_default ? 1 : 0);
    if (req.body.is_default) db.prepare("INSERT INTO settings (key, value, type, category) VALUES ('START_ROOM_URL', ?, 'string', 'maps') ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(req.body.url);
    return result.lastInsertRowid;
  });
  const id = transaction(); audit(req.admin.id, "CREATE", "map", id); flash(req, "success", "Map added."); res.redirect("/maps");
});
app.get("/maps/:id", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), (req, res) => {
  const map = db.prepare("SELECT * FROM maps WHERE id = ?").get(req.params.id); if (!map) return res.status(404).send("Map not found");
  res.send(page(req, "Edit map", `<section class="card narrow"><form method="post" action="/maps/${map.id}" class="stack">${csrf(req)}<label>Name<input name="name" value="${h(map.name)}" required></label><label>Map URL<input type="url" name="url" value="${h(map.url)}" required></label><label>Description<textarea name="description">${h(map.description || "")}</textarea></label><label>Status<select name="status"><option${selected(map.status, "active")}>active</option><option${selected(map.status, "inactive")}>inactive</option></select></label><label class="check"><input type="checkbox" name="is_default"${checked(map.is_default)}> Default start room</label><button class="primary">Save map</button></form></section>`));
});
app.post("/maps/:id", requireRoles("CAMPUS_ADMIN", "MAP_MANAGER"), verifyCsrf, (req, res) => {
  const transaction = db.transaction(() => {
    if (req.body.is_default) db.prepare("UPDATE maps SET is_default = 0").run();
    db.prepare("UPDATE maps SET name=?, url=?, description=?, is_default=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.body.name, req.body.url, req.body.description, req.body.is_default ? 1 : 0, req.body.status, req.params.id);
    if (req.body.is_default) db.prepare("INSERT INTO settings (key, value, type, category) VALUES ('START_ROOM_URL', ?, 'string', 'maps') ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP").run(req.body.url);
  }); transaction(); audit(req.admin.id, "UPDATE", "map", req.params.id); flash(req, "success", "Map updated."); res.redirect("/maps");
});

app.get("/oauth", requireRoles("CAMPUS_ADMIN", "CONFIG_MANAGER"), (req, res) => {
  const config = getOAuthConfig() || {};
  const presets = JSON.stringify(oauthPresets()).replace(/</g, "\\u003c");
  res.send(page(req, "1122 Intranet OAuth", `<section class="card"><div class="section-heading"><div><h2>Client-facing login</h2><p>Configure the OAuth client created in 1122 Gateway. This does not affect admin login.</p></div>${badge(config.enabled ? "active" : "inactive")}</div><form id="oauth-config-form" method="post" action="/oauth" class="form-grid">${csrf(req)}<label class="check span-2"><input type="checkbox" name="enabled"${checked(config.enabled)}> Enable 1122 Intranet login</label><label class="span-2">Environment preset<select name="environment_preset" onchange="applyOAuthPreset(this.value)"><option value="custom"${selected(config.environment_preset || "custom", "custom")}>Custom</option><option value="local_host_gateway"${selected(config.environment_preset, "local_host_gateway")}>Local host gateway</option><option value="shared_docker"${selected(config.environment_preset, "shared_docker")}>Shared Docker network</option><option value="production"${selected(config.environment_preset, "production")}>Production</option></select></label><label>Client ID<input name="client_id" value="${h(config.client_id || "")}"></label><label>Client secret<input type="password" name="client_secret" placeholder="${config.has_client_secret ? "Stored — leave blank to keep" : "Required when enabled"}"></label><p class="muted span-2">Changing the Client ID requires the matching new client secret. Saves with a changed Client ID and a blank secret are blocked.</p><label>Token authentication<select name="token_endpoint_auth_method"><option value="client_secret_post"${selected(config.token_endpoint_auth_method || "client_secret_post", "client_secret_post")}>client_secret_post</option><option value="client_secret_basic"${selected(config.token_endpoint_auth_method, "client_secret_basic")}>client_secret_basic</option><option value="none"${selected(config.token_endpoint_auth_method, "none")}>none (public client)</option></select></label><label>Authorization URL<input type="url" name="authorization_url" value="${h(config.authorization_url || "")}"></label><label>Token URL<input type="url" name="token_url" value="${h(config.token_url || "")}"></label><label>User info URL<input type="url" name="user_info_url" value="${h(config.user_info_url || "")}"></label><label>Redirect URI<input type="url" name="redirect_uri" value="${h(config.redirect_uri || "")}"></label><label>Scopes<input name="scopes" value="${h(config.scopes || "openid profile email")}"></label><label>Public campus domain<input name="public_domain" value="${h(config.public_domain || "")}"></label><label>Session domain<input name="session_domain" value="${h(config.session_domain || "")}"></label><label>Session secret<input type="password" name="session_secret" placeholder="Stored — leave blank to keep"></label><label class="check"><input type="checkbox" name="session_secure"${checked(config.session_secure)}> Secure session cookie</label><label>Login page title<input name="login_page_title" value="${h(config.login_page_title || "1122 Virtual Campus")}"></label><label>Login button label<input name="login_button_label" value="${h(config.login_button_label || "Login with 1122 Intranet")}"></label><div class="span-2"><button class="primary">Save OAuth configuration</button><p class="muted">Presets fill editable values. Secrets are encrypted at rest and never displayed. Saved values are published to oauth-guard immediately.</p></div></form><script>const oauthPresets=${presets};function applyOAuthPreset(name){const preset=oauthPresets[name];if(!preset)return;const form=document.getElementById('oauth-config-form');for(const [key,value] of Object.entries(preset)){const field=form.elements[key];if(!field)continue;if(field.type==='checkbox')field.checked=Boolean(value);else field.value=value;}}</script></section>`));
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
    .run(req.body.enabled ? 1 : 0, clientId, req.body.client_secret ? encrypt(req.body.client_secret) : current.client_secret_encrypted, authMethod, req.body.authorization_url, req.body.token_url, req.body.user_info_url, req.body.redirect_uri, req.body.scopes, req.body.public_domain, req.body.session_secret ? encrypt(req.body.session_secret) : current.session_secret_encrypted, req.body.session_domain, req.body.session_secure ? 1 : 0, req.body.login_page_title, req.body.login_button_label, preset);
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
module.exports = app;
