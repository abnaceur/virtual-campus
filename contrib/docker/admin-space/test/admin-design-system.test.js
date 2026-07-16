const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
const css = fs.readFileSync(path.join(root, "public/admin.css"), "utf8");
const client = fs.readFileSync(path.join(root, "public/admin.js"), "utf8");

test("admin shell exposes accessible navigation and feedback landmarks", () => {
  assert.match(server, /class="skip-link" href="#main-content"/);
  assert.match(server, /id="admin-navigation" aria-label="Admin navigation"/);
  assert.match(server, /aria-controls="admin-navigation" aria-expanded="false"/);
  assert.match(server, /aria-current="page"/);
  assert.match(server, /role="\$\{flash\.type === "error" \? "alert" : "status"\}"/);
});

test("mobile navigation traps and restores focus and supports Escape", () => {
  assert.match(client, /returnFocus = document\.activeElement/);
  assert.match(client, /returnFocus\?\.focus\(\)/);
  assert.match(client, /event\.key === "Escape"/);
  assert.match(client, /event\.key !== "Tab"/);
  assert.match(css, /\.nav-open \{ overflow: hidden; \}/);
});

test("desktop sidebar collapse is accessible, persistent, and layout-safe", () => {
  assert.match(server, /data-sidebar-collapse/);
  assert.match(server, /aria-label="Collapse sidebar"/);
  assert.match(server, /class="nav-label"/);
  assert.match(client, /1122-admin-sidebar-collapsed/);
  assert.match(client, /setSidebarCollapsed/);
  assert.match(client, /aria-expanded/);
  assert.match(css, /\.sidebar-collapsed\.admin-shell \{ grid-template-columns: 76px minmax\(0, 1fr\); \}/);
  assert.match(css, /\.sidebar-collapsed \.nav-label/);
});

test("mandatory change-password flow renders as an accessible modal", () => {
  assert.match(server, /class="page-modal" role="dialog" aria-modal="true"/);
  assert.match(server, /aria-labelledby="change-password-title"/);
  assert.match(server, /data-page-modal/);
  assert.match(client, /pageModal\.querySelector\("\[autofocus\]"\)/);
  assert.match(client, /setAttribute\("inert", ""\)/);
  assert.match(css, /\.page-modal \{[^}]*max-height: calc\(100dvh - 48px\)/);
});

test("design system defines tokens and responsive safeguards", () => {
  for (const token of [
    "--color-app-bg", "--color-surface", "--color-text", "--color-primary",
    "--color-success", "--color-warning", "--color-error", "--color-focus",
    "--space-1", "--space-12", "--radius-card", "--z-drawer", "--z-modal"
  ]) assert.ok(css.includes(token), `missing token ${token}`);
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /@media \(max-width: 700px\)/);
  assert.match(css, /@media \(max-width: 380px\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /container: admin-content \/ inline-size/);
  assert.match(css, /@container admin-content \(max-width: 980px\)/);
  assert.match(css, /@container admin-content \(max-width: 680px\)/);
  assert.match(css, /min-width: 320px/);
});

test("map create and edit use one grouped form renderer", () => {
  assert.match(server, /function mapForm\(req, map = null\)/);
  assert.match(server, /<fieldset><legend>Identity<\/legend>/);
  assert.match(server, /<fieldset><legend>Routing<\/legend>/);
  assert.match(server, /<fieldset><legend>Map resources<\/legend>/);
  assert.match(server, /<fieldset><legend>Availability<\/legend>/);
  assert.match(server, /data-copy=/);
});
