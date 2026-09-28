module.exports = function seedDefaultSettings(db, encrypt) {
  const publicScheme = process.env.PUBLIC_URL_SCHEME || (process.env.SESSION_SECURE === "false" ? "http" : "https");
  const publicDomain = process.env.DOMAIN || "campus.1122.academy";
  const redirectUri = process.env.OAUTH_REDIRECT_URI || `${publicScheme}://${publicDomain}/oauth/callback`;
  const providerBaseUrl = String(process.env.OAUTH_PROVIDER_BASE_URL || "").replace(/\/$/, "");
  const gatewayBaseUrl = String(
    process.env.GATEWAY_BASE_URL ||
    process.env.P2P_GATEWAY_BASE_URL ||
    process.env.P2P_OAUTH_SHARED_BASE_URL ||
    process.env.OAUTH_PROVIDER_BASE_URL ||
    (process.env.NODE_ENV === "production" ? "" : "http://host.docker.internal:3001")
  ).replace(/\/$/, "");
  const gatewayTokenUrl = process.env.GATEWAY_TOKEN_URL || `${gatewayBaseUrl}/v1/oauth/token`;
  const environmentPreset = process.env.OAUTH_ENVIRONMENT_PRESET || (process.env.NODE_ENV === "production" ? "production" : "custom");
  const settings = [
    ["SERVER_NAME", "1122 Virtual Campus", "string", "general", 0],
    ["SERVER_MOTD", "Welcome to 1122 Virtual Campus", "string", "general", 0],
    ["DOMAIN", publicDomain, "string", "general", 0],
    ["SERVER_ICON", "/static/images/1122/favicon.png", "string", "general", 0],
    ["CONTACT_URL", "", "url", "general", 0],
    ["ENVIRONMENT_MODE", process.env.NODE_ENV || "production", "string", "general", 0],
    ["DEBUG_MODE", "false", "boolean", "monitoring", 0],
    ["SECRET_KEY", process.env.SECRET_KEY || "", "string", "security", 1],
    ["ACME_EMAIL", process.env.ACME_EMAIL || "", "string", "security", 0],
    ["JITSI_URL", process.env.JITSI_URL || "meet.1122.academy", "string", "video", 0],
    ["JITSI_PRIVATE_MODE", process.env.JITSI_PRIVATE_MODE || "true", "boolean", "video", 0],
    ["LIVEKIT_HOST", "", "url", "video", 0],
    ["LIVEKIT_API_KEY", "", "string", "video", 1],
    ["LIVEKIT_API_SECRET", "", "string", "video", 1],
    ["BBB_URL", "", "url", "video", 0],
    ["BBB_SECRET", "", "string", "video", 1],
    ["STUN_SERVER", "", "string", "video", 0],
    ["TURN_SERVER", "", "string", "video", 0],
    ["TURN_USER", "", "string", "video", 1],
    ["TURN_PASSWORD", "", "string", "video", 1],
    ["ENABLE_MAP_EDITOR", "true", "boolean", "maps", 0],
    ["START_ROOM_URL", process.env.START_ROOM_URL || `/_/global/${publicDomain}/maps/1122-maps/map-1122-campus.json`, "string", "maps", 0],
    ["MAP_STORAGE_URL", "map-storage:50053", "string", "maps", 0],
    ["PUBLIC_MAP_STORAGE_URL", `https://${publicDomain}/map-storage`, "url", "maps", 0],
    ["INTERNAL_MAP_STORAGE_URL", "http://map-storage:3000", "url", "maps", 0],
    ["MAP_STORAGE_API_TOKEN", process.env.MAP_STORAGE_API_TOKEN || "", "string", "maps", 1],
    ["ENABLE_CHAT", "true", "boolean", "chat", 0],
    ["ENABLE_CHAT_UPLOAD", "true", "boolean", "chat", 0],
    ["UPLOAD_MAX_FILESIZE", "10485760", "number", "chat", 0],
    ["DISABLE_ANONYMOUS", "false", "boolean", "security", 0],
    ["PROMETHEUS_AUTHORIZATION_TOKEN", "", "string", "monitoring", 1],
    ["SENTRY_DSN_FRONT", "", "url", "monitoring", 1],
    ["EXTERNAL_INTEGRATIONS_JSON", "{}", "json", "integrations", 0],
    ["VC_ANALYTICS_ENABLED", process.env.VC_ANALYTICS_ENABLED || "true", "boolean", "analytics", 0],
    ["VC_ANALYTICS_DB_URL", process.env.VC_ANALYTICS_DB_URL || "", "string", "analytics", 1],
    ["VC_ANALYTICS_RETENTION_DAYS", process.env.VC_ANALYTICS_RETENTION_DAYS || "180", "number", "analytics", 0],
    ["VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS", process.env.VC_ANALYTICS_MOVEMENT_SAMPLE_SECONDS || "30", "number", "analytics", 0],
    ["VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD", process.env.VC_ANALYTICS_MOVEMENT_DISTANCE_THRESHOLD || "320", "number", "analytics", 0],
    ["VC_ANALYTICS_CAPTURE_INTERACTIONS", process.env.VC_ANALYTICS_CAPTURE_INTERACTIONS || "true", "boolean", "analytics", 0],
    ["VC_ANALYTICS_CAPTURE_MOVEMENT", process.env.VC_ANALYTICS_CAPTURE_MOVEMENT || "true", "boolean", "analytics", 0],
    ["VC_STAFF_BADGE_ENABLED", process.env.VC_STAFF_BADGE_ENABLED || "true", "boolean", "analytics", 0],
    ["VC_STAFF_BADGE_LABEL", process.env.VC_STAFF_BADGE_LABEL || "staff", "string", "analytics", 0],
    ["VC_STAFF_BADGE_BACKGROUND", process.env.VC_STAFF_BADGE_BACKGROUND || "#0057B8", "string", "analytics", 0],
    ["VC_STAFF_BADGE_TEXT", process.env.VC_STAFF_BADGE_TEXT || "#FFFFFF", "string", "analytics", 0],
    ["VC_REPORT_TIMEZONE", process.env.VC_REPORT_TIMEZONE || "Asia/Dubai", "string", "analytics", 0],
    ["GATEWAY_STATUS", process.env.GATEWAY_STATUS || "disabled", "string", "integrations", 0],
    ["GATEWAY_BASE_URL", gatewayBaseUrl, "url", "integrations", 0],
    ["GATEWAY_TOKEN_URL", gatewayTokenUrl, "url", "integrations", 0],
    ["GATEWAY_CLIENT_ID", process.env.GATEWAY_CLIENT_ID || "", "string", "integrations", 0],
    ["GATEWAY_CLIENT_SECRET", process.env.GATEWAY_CLIENT_SECRET || "", "string", "integrations", 1],
    ["GATEWAY_TOKEN_AUTH_METHOD", process.env.GATEWAY_TOKEN_AUTH_METHOD || "client_secret_post", "string", "integrations", 0],
    ["GATEWAY_SCOPES", process.env.GATEWAY_SCOPES || "cursus.read.any", "string", "integrations", 0],
    ["GATEWAY_SYNC_INTERVAL_MS", process.env.GATEWAY_SYNC_INTERVAL_MS || "900000", "number", "integrations", 0]
  ];
  const insert = db.prepare("INSERT OR IGNORE INTO settings (key, value, type, category, is_secret) VALUES (?, ?, ?, ?, ?)");
  const transaction = db.transaction(() => settings.forEach((setting) => {
    const [key, value, type, category, isSecret] = setting;
    insert.run(key, isSecret ? encrypt(value) : value, type, category, isSecret);
  }));
  transaction();
  const environmentClientId = process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID || "";
  const environmentClientSecret = process.env.OAUTH_CLIENT_SECRET || process.env.OPENID_CLIENT_SECRET || "";
  const environmentEnabled = Boolean(environmentClientId && environmentClientSecret);
  db.prepare(`INSERT OR IGNORE INTO oauth_client_config
    (id, enabled, client_id, client_secret_encrypted, token_endpoint_auth_method, authorization_url, token_url, user_info_url, redirect_uri, scopes,
     public_domain, session_domain, session_secure, login_page_title, login_button_label, environment_preset,
     session_secret_encrypted)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '1122 Virtual Campus', 'Login with 1122 Intranet', ?, ?)`)
    .run(environmentEnabled ? 1 : 0, environmentClientId || null, encrypt(environmentClientSecret), process.env.OAUTH_TOKEN_AUTH_METHOD || "client_secret_post",
      process.env.OAUTH_AUTHORIZE_API_URL || process.env.OAUTH_AUTHORIZE_URL || `${providerBaseUrl}/v1/oauth/authorize`,
      process.env.OAUTH_TOKEN_URL || `${providerBaseUrl}/v1/oauth/token`,
      process.env.OAUTH_USERINFO_URL || `${providerBaseUrl}/v1/oauth/userinfo`,
      redirectUri,
      process.env.OAUTH_SCOPES || "openid profile email cursus", publicDomain,
      process.env.SESSION_DOMAIN || "campus.1122.academy", process.env.SESSION_SECURE === "false" ? 0 : 1, environmentPreset,
      encrypt(process.env.SESSION_SECRET || "change-this-oauth-session-secret"));
  const oauthConfig = db.prepare("SELECT scopes FROM oauth_client_config WHERE id=1").get();
  const oauthScopes = new Set(String(oauthConfig?.scopes || "").trim().split(/\s+/).filter(Boolean));
  for (const requiredScope of ["openid", "profile", "email", "cursus"]) oauthScopes.add(requiredScope);
  db.prepare("UPDATE oauth_client_config SET scopes=? WHERE id=1").run(Array.from(oauthScopes).join(" "));
};
