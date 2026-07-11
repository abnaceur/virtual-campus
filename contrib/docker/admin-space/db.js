const { DatabaseSync } = require("node:sqlite");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DB_PATH = process.env.ADMIN_DB_PATH || path.join(__dirname, "data", "admin.sqlite");
const RUNTIME_CONFIG_PATH = process.env.OAUTH_RUNTIME_CONFIG || path.join(__dirname, "runtime", "oauth-config.json");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(path.dirname(RUNTIME_CONFIG_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
db.transaction = (operation) => (...args) => {
  db.exec("BEGIN");
  try { const result = operation(...args); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
};

db.exec(`
CREATE TABLE IF NOT EXISTS admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS campus_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, provider_user_id TEXT NOT NULL UNIQUE,
  email TEXT, full_name TEXT, photo_url TEXT, status TEXT NOT NULL DEFAULT 'active',
  last_login_at TEXT, raw_profile_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS oauth_client_config (
  id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 0,
  client_id TEXT, client_secret_encrypted TEXT, token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_post', authorization_url TEXT, token_url TEXT,
  user_info_url TEXT, redirect_uri TEXT, scopes TEXT, public_domain TEXT,
  session_secret_encrypted TEXT, session_domain TEXT, session_secure INTEGER NOT NULL DEFAULT 1,
  login_page_title TEXT, login_button_label TEXT, environment_preset TEXT NOT NULL DEFAULT 'custom',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS maps (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL,
  description TEXT, is_default INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS campus_map_cursus_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campus_map_id INTEGER NOT NULL,
  gateway_cursus_id INTEGER NOT NULL,
  gateway_cursus_session_id INTEGER NOT NULL,
  gateway_cursus_name TEXT,
  gateway_cursus_session_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  starts_at TEXT,
  ends_at TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  created_by_user_id INTEGER,
  updated_by_user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at TEXT,
  FOREIGN KEY(campus_map_id) REFERENCES maps(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_session_map ON campus_map_cursus_sessions(gateway_cursus_session_id) WHERE status = 'active' AND deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS gateway_cursus_session_cache (
  gateway_cursus_id INTEGER NOT NULL,
  gateway_cursus_session_id INTEGER PRIMARY KEY,
  cursus_name TEXT NOT NULL,
  cursus_session_name TEXT NOT NULL,
  cursus_session_slug TEXT,
  status TEXT NOT NULL,
  start_at TEXT,
  end_at TEXT,
  synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, value TEXT,
  type TEXT NOT NULL DEFAULT 'string', category TEXT NOT NULL DEFAULT 'general',
  is_secret INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_user_id INTEGER, action TEXT NOT NULL,
  entity_type TEXT NOT NULL, entity_id TEXT, metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(admin_user_id) REFERENCES admin_users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  sid TEXT PRIMARY KEY, session_json TEXT NOT NULL, expires_at INTEGER NOT NULL
);
`);

const oauthColumns = new Set(db.prepare("PRAGMA table_info(oauth_client_config)").all().map((column) => column.name));
if (!oauthColumns.has("environment_preset")) {
  db.exec("ALTER TABLE oauth_client_config ADD COLUMN environment_preset TEXT NOT NULL DEFAULT 'custom'");
}
if (!oauthColumns.has("token_endpoint_auth_method")) {
  db.exec("ALTER TABLE oauth_client_config ADD COLUMN token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_post'");
}

const mapColumns = new Set(db.prepare("PRAGMA table_info(maps)").all().map((column) => column.name));
const addMapColumn = (name, sql) => { if (!mapColumns.has(name)) db.exec(`ALTER TABLE maps ADD COLUMN ${sql}`); };
addMapColumn("slug", "slug TEXT");
addMapColumn("map_type", "map_type TEXT NOT NULL DEFAULT 'remote_map_url'");
addMapColumn("play_path", "play_path TEXT");
addMapColumn("map_url", "map_url TEXT");
addMapColumn("wam_url", "wam_url TEXT");
addMapColumn("authentication_mandatory", "authentication_mandatory INTEGER NOT NULL DEFAULT 1");
addMapColumn("priority", "priority INTEGER NOT NULL DEFAULT 100");
addMapColumn("preview_image_url", "preview_image_url TEXT");
addMapColumn("metadata_json", "metadata_json TEXT");
addMapColumn("deleted_at", "deleted_at TEXT");
db.exec("UPDATE maps SET slug = lower(replace(name, ' ', '-')) WHERE slug IS NULL OR slug = '';");
db.exec("UPDATE maps SET play_path = url WHERE play_path IS NULL OR play_path = '';");
db.exec("UPDATE maps SET map_url = url WHERE map_url IS NULL OR map_url = '';");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_maps_slug ON maps(slug);");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_maps_active_default ON maps(is_default) WHERE is_default = 1 AND status = 'active' AND deleted_at IS NULL;");
db.exec("DROP INDEX IF EXISTS uq_active_session_map;");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_active_session_map_pair ON campus_map_cursus_sessions(gateway_cursus_session_id, campus_map_id) WHERE status = 'active' AND deleted_at IS NULL;");
db.exec("CREATE INDEX IF NOT EXISTS idx_campus_map_cursus_sessions_map ON campus_map_cursus_sessions(campus_map_id);");
db.exec("CREATE INDEX IF NOT EXISTS idx_maps_active_deleted ON maps(status, deleted_at);");

function encryptionKey() {
  return crypto.createHash("sha256").update(process.env.ADMIN_ENCRYPTION_KEY || process.env.ADMIN_SESSION_SECRET || "change-this-admin-encryption-key").digest();
}
function encrypt(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
}
function decrypt(value) {
  if (!value) return "";
  const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
function audit(adminId, action, entityType, entityId, metadata = {}) {
  db.prepare("INSERT INTO audit_logs (admin_user_id, action, entity_type, entity_id, metadata_json) VALUES (?, ?, ?, ?, ?)")
    .run(adminId || null, action, entityType, entityId == null ? null : String(entityId), JSON.stringify(metadata));
}
function getOAuthConfig({ includeSecrets = false } = {}) {
  const row = db.prepare("SELECT * FROM oauth_client_config WHERE id = 1").get();
  if (!row) return null;
  const config = { ...row, enabled: Boolean(row.enabled), session_secure: Boolean(row.session_secure) };
  config.has_client_secret = Boolean(row.client_secret_encrypted);
  config.has_session_secret = Boolean(row.session_secret_encrypted);
  if (includeSecrets) {
    config.client_secret = decrypt(row.client_secret_encrypted);
    config.session_secret = decrypt(row.session_secret_encrypted);
  }
  delete config.client_secret_encrypted;
  delete config.session_secret_encrypted;
  return config;
}
function exportOAuthConfig() {
  const config = getOAuthConfig({ includeSecrets: true });
  if (!config) return;
  const temporary = `${RUNTIME_CONFIG_PATH}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  let fileDescriptor;
  try {
    fileDescriptor = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fileDescriptor, JSON.stringify(config, null, 2));
    fs.fsyncSync(fileDescriptor);
    fs.closeSync(fileDescriptor);
    fileDescriptor = undefined;
    fs.renameSync(temporary, RUNTIME_CONFIG_PATH);
    const directoryDescriptor = fs.openSync(path.dirname(RUNTIME_CONFIG_PATH), "r");
    try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
  } catch (error) {
    if (fileDescriptor !== undefined) fs.closeSync(fileDescriptor);
    try { fs.unlinkSync(temporary); } catch (cleanupError) { if (cleanupError.code !== "ENOENT") throw cleanupError; }
    throw error;
  }
}

module.exports = { db, encrypt, decrypt, audit, getOAuthConfig, exportOAuthConfig, DB_PATH, RUNTIME_CONFIG_PATH };
