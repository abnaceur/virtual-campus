require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const axios = require("axios");
const session = require("express-session");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = Number(process.env.PORT || 3002);
const CONFIG_PATH = process.env.OAUTH_RUNTIME_CONFIG || "/runtime/oauth-config.json";
const pkceStore = new Map();
const OAUTH_PARAMETER_NAMES = ["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method"];
const SENSITIVE_LOG_KEY = /(^|_)(access_token|refresh_token|client_secret|code_verifier|password|token|secret)($|_)/i;
const SAFE_TOKEN_LOG_KEYS = new Set(["token_url", "token_endpoint_auth_method"]);
const TOKEN_AUTH_METHODS = new Set(["client_secret_basic", "client_secret_post", "none"]);
const STRING_CONFIG_FIELDS = [
  "client_id", "authorization_url", "token_url", "user_info_url", "redirect_uri", "scopes",
  "public_domain", "login_page_title", "login_button_label"
];

function envBoolean(value, fallback = false) {
  if (value == null || value === "") return fallback;
  return String(value).toLowerCase() === "true";
}
function publicScheme() {
  if (process.env.PUBLIC_URL_SCHEME) return process.env.PUBLIC_URL_SCHEME;
  if (process.env.SESSION_SECURE != null) return envBoolean(process.env.SESSION_SECURE, true) ? "https" : "http";
  return process.env.NODE_ENV === "production" ? "https" : "http";
}
function derivedRedirectUri() {
  const domain = process.env.DOMAIN || process.env.PUBLIC_DOMAIN || "campus.1122.academy";
  return `${publicScheme()}://${domain}/oauth/callback`;
}
function environmentConfig() {
  const providerBaseUrl = String(process.env.OAUTH_PROVIDER_BASE_URL || "").replace(/\/$/, "");
  const tokenAuthMethod = process.env.OAUTH_TOKEN_AUTH_METHOD || "client_secret_post";
  return {
    enabled: envBoolean(process.env.OAUTH_ENABLED, Boolean(process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID)),
    client_id: process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID || "",
    client_secret: process.env.OAUTH_CLIENT_SECRET || process.env.OPENID_CLIENT_SECRET || "",
    token_endpoint_auth_method: TOKEN_AUTH_METHODS.has(tokenAuthMethod) ? tokenAuthMethod : "client_secret_post",
    authorization_url: process.env.OAUTH_AUTHORIZE_API_URL || process.env.OAUTH_AUTHORIZE_URL || `${providerBaseUrl}/v1/oauth/authorize`,
    token_url: process.env.OAUTH_TOKEN_URL || `${providerBaseUrl}/v1/oauth/token`,
    user_info_url: process.env.OAUTH_USERINFO_URL || `${providerBaseUrl}/v1/oauth/userinfo`,
    redirect_uri: process.env.OAUTH_REDIRECT_URI || derivedRedirectUri(),
    scopes: process.env.OAUTH_SCOPES || "openid profile email cursus",
    public_domain: process.env.DOMAIN || "campus.1122.academy",
    session_secret: process.env.SESSION_SECRET || "change-this-oauth-session-secret",
    session_domain: process.env.SESSION_DOMAIN || "campus.1122.academy",
    session_secure: envBoolean(process.env.SESSION_SECURE, process.env.NODE_ENV === "production"),
    login_page_title: process.env.OAUTH_LOGIN_TITLE || "1122 Virtual Campus",
    login_button_label: process.env.OAUTH_LOGIN_BUTTON || "Login with 1122 Intranet"
  };
}
function maskUrl(urlString) {
  try {
    const url = new URL(urlString);
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(urlString || "");
  }
}
function resolvedConfig() {
  const environment = environmentConfig();
  try {
    if (!fs.existsSync(CONFIG_PATH)) return environment;
    const runtime = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) throw new Error("configuration must be a JSON object");
    const current = { ...environment };
    for (const field of STRING_CONFIG_FIELDS) {
      if (typeof runtime[field] === "string" && runtime[field].trim()) current[field] = runtime[field].trim();
    }
    for (const field of ["client_secret", "session_secret"]) {
      if (typeof runtime[field] === "string" && runtime[field]) current[field] = runtime[field];
    }
    if (typeof runtime.session_domain === "string") current.session_domain = runtime.session_domain.trim();
    if (runtime.enabled !== undefined) current.enabled = envBoolean(runtime.enabled, environment.enabled);
    if (runtime.session_secure !== undefined) current.session_secure = envBoolean(runtime.session_secure, environment.session_secure);
    if (TOKEN_AUTH_METHODS.has(runtime.token_endpoint_auth_method)) current.token_endpoint_auth_method = runtime.token_endpoint_auth_method;
    return current;
  } catch (error) { console.error("Unable to read admin-managed OAuth configuration:", error.message); }
  return environment;
}
function normalizeRedirectUri(value, fallback) {
  const candidate = String(value || "").trim();
  return candidate || fallback;
}
function parseTokenResponse(data) {
  if (!data || typeof data !== "object") return { accessToken: "" };
  return {
    accessToken: data.access_token || "",
    raw: data
  };
}
function sanitizeUsername(value) {
  if (typeof value !== "string") return "";
  const cleaned = value.trim();
  if (!cleaned) return "";
  return cleaned.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 32);
}
function resolveOAuthFullName(raw) {
  const profile = raw && typeof raw === "object" ? raw : {};
  return String(profile.name || profile.fullName || profile.full_name || profile.display_name || "").trim();
}
function resolveOAuthUsername(raw) {
  const profile = raw && typeof raw === "object" ? raw : {};
  const fullName = resolveOAuthFullName(profile);
  return (
    sanitizeUsername(profile.git_username) ||
    sanitizeUsername(profile.preferred_username) ||
    sanitizeUsername(profile.username) ||
    sanitizeUsername(fullName)
  );
}
function resolveSessionUsername(user) {
  const profile = user && typeof user === "object" ? user : {};
  return (
    sanitizeUsername(profile.username) ||
    sanitizeUsername(profile.git_username) ||
    sanitizeUsername(profile.preferred_username) ||
    sanitizeUsername(profile.full_name) ||
    sanitizeUsername(profile.name)
  );
}
function normalizeUserProfile(profile) {
  const raw = profile && typeof profile === "object" ? profile : {};
  const externalId = String(raw.sub || raw.user_id || raw.id || raw.uuid || "").trim();
  const email = String(raw.email || raw.email_address || "").trim();
  const username = resolveOAuthUsername(raw);
  const gitUsername = sanitizeUsername(raw.git_username);
  const preferredUsername = sanitizeUsername(raw.preferred_username);
  const name = resolveOAuthFullName(raw) || username;
  const photo = String(raw.picture || raw.avatar || raw.avatar_url || raw.photo_url || "").trim();
  return {
    externalId,
    email,
    name,
    username,
    git_username: gitUsername || null,
    preferred_username: preferredUsername || username || null,
    photo,
    primary_cursus_session_id: raw.primary_cursus_session_id || null,
    primary_cursus_id: raw.primary_cursus_id || null,
    cursus: Array.isArray(raw.cursus) ? raw.cursus : [],
    raw
  };
}
function sanitizeForLog(value, seen = new WeakSet()) {
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeForLog(item, seen));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    SENSITIVE_LOG_KEY.test(key) && !SAFE_TOKEN_LOG_KEYS.has(key) ? "[REDACTED]" : sanitizeForLog(item, seen)
  ]));
}
function oauthFailure(req, res, step, message, details = {}) {
  console.error(`[oauth-gateway] ${step}: ${message}`, sanitizeForLog(details));
  return res.redirect(publicUrl(req.oauthConfig, `/error?error=${encodeURIComponent(message)}`));
}
function publicUrl(current, pathname = "") {
  const scheme = current.session_secure ? "https" : "http";
  return `${scheme}://${current.public_domain}${pathname}`;
}
function safeRelativeRedirect(value) {
  const candidate = String(value || "/");
  return candidate.startsWith("/") && !candidate.startsWith("//") ? candidate : "/";
}
function authorizationUrl(current, parameters) {
  const url = new URL(current.authorization_url);
  for (const name of ["access_token", "refresh_token", "token", "jwt", "client_secret", "code_verifier", "password"]) url.searchParams.delete(name);
  for (const name of OAUTH_PARAMETER_NAMES) url.searchParams.delete(name);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  return url.toString();
}
function oauthConfigFingerprint(current) {
  return crypto.createHash("sha256").update(JSON.stringify([
    current.client_id,
    current.redirect_uri,
    current.authorization_url,
    current.token_url,
    current.scopes
  ])).digest("hex");
}
function providerFailureDetails(data) {
  if (data && typeof data === "object") {
    return {
      provider_error: String(data.error || data.code || "").slice(0, 200),
      provider_message: String(data.error_description || data.message || "").slice(0, 500)
    };
  }
  return { provider_error: "", provider_message: String(data || "").slice(0, 500) };
}
function tokenExchangeDetails(current, redirectUri) {
  return {
    client_id: current.client_id,
    redirect_uri: redirectUri,
    token_url: maskUrl(current.token_url),
    token_endpoint_auth_method: current.token_endpoint_auth_method
  };
}
function h(value = "") { return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
function brandedPage(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · 1122 Virtual Campus</title><meta name="description" content="1122 Virtual Campus"><link rel="icon" href="/public/favicon.png"><style>:root{font-family:Inter,system-ui,sans-serif;color:#15203a}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:radial-gradient(circle at 20% 10%,#2874de,transparent 38%),linear-gradient(145deg,#0c162d,#1a315c)}main{width:min(100%,480px);padding:42px;background:#fffffff7;border:1px solid #ffffff45;border-radius:20px;box-shadow:0 25px 80px #03081770;text-align:center}.logo{width:145px;height:95px;object-fit:contain}h1{font-size:28px;margin:15px 0 9px}p{color:#667188;line-height:1.55}.button{display:block;margin-top:28px;padding:14px 20px;border-radius:9px;background:#1769ee;color:#fff;text-decoration:none;font-weight:750}.meta{margin-top:22px;font-size:11px;color:#8791a5}.error{color:#b92d42;background:#fdebed;border-radius:8px;padding:12px}</style></head><body><main><img class="logo" src="/public/1122-logo.png" alt="1122">${content}<div class="meta">1122 Academy · Secure campus access</div></main></body></html>`;
}

app.set("trust proxy", 1);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
const sessionStore = new session.MemoryStore();
let activeSessionMiddleware;
let activeSessionFingerprint;
app.use((req, res, next) => {
  req.oauthConfig = resolvedConfig();
  const sessionFingerprint = crypto.createHash("sha256").update(JSON.stringify([
    req.oauthConfig.session_secret,
    req.oauthConfig.session_domain,
    req.oauthConfig.session_secure
  ])).digest("hex");
  if (sessionFingerprint !== activeSessionFingerprint) {
    activeSessionFingerprint = sessionFingerprint;
    activeSessionMiddleware = session({
      name: "1122.campus.sid", secret: req.oauthConfig.session_secret, store: sessionStore,
      resave: false, saveUninitialized: false,
      cookie: { secure: req.oauthConfig.session_secure, httpOnly: true, sameSite: "lax", domain: req.oauthConfig.session_domain || undefined, maxAge: 24 * 60 * 60 * 1000 }
    });
  }
  activeSessionMiddleware(req, res, next);
});
app.use("/public", express.static(path.join(__dirname, "public")));

app.get("/health", (req, res) => res.json({ status: "ok", service: "1122-oauth-guard", oauthEnabled: Boolean(req.oauthConfig.enabled) }));
app.get("/auth/health", (req, res) => res.json({ status: "ok", service: "1122-oauth-guard", oauthEnabled: Boolean(req.oauthConfig.enabled) }));
app.get("/auth/verify", async (req, res) => {
  const current = req.oauthConfig;
  if (!current.enabled) return res.status(503).send(brandedPage("Login unavailable", `<h1>1122 Virtual Campus</h1><p class="error">Campus login is not configured yet. Please contact a 1122 platform administrator.</p>`));
  if (!req.session.user_data) {
    const original = req.get("x-forwarded-uri") || "/";
    return res.redirect(302, publicUrl(current, `/auth/login-page?redirect=${encodeURIComponent(original)}`));
  }
  if (req.session.oauth_config_fingerprint !== oauthConfigFingerprint(current)) {
    const original = req.get("x-forwarded-uri") || "/";
    return req.session.destroy(() => res.redirect(302, publicUrl(current, `/auth/login-page?redirect=${encodeURIComponent(original)}`)));
  }
  if (process.env.ADMIN_INTERNAL_URL && process.env.ADMIN_INTERNAL_TOKEN) {
    const profile = req.session.user_data;
    const providerId = String(profile.id || profile.sub || profile.user_id || "");
    try {
      const status = await axios.get(`${process.env.ADMIN_INTERNAL_URL}/internal/campus-users/${encodeURIComponent(providerId)}/status`, {
        headers: { "x-admin-internal-token": process.env.ADMIN_INTERNAL_TOKEN }, timeout: 5000
      });
      if (!["active", "inactive", "blocked"].includes(status.data?.status)) throw new Error("Invalid status");
      req.session.user_status = status.data.status;
    } catch {
      // Missing users or an unavailable status service cannot authorize a session.
      return res.sendStatus(503);
    }
  }
  if (req.session.user_status === "blocked" || req.session.user_status === "inactive") return res.status(403).send(brandedPage("Access blocked", `<h1>Campus access unavailable</h1><p class="error">Your 1122 Virtual Campus account is not active. Contact an administrator.</p>`));
  const user = req.session.user_data;
  const username = resolveSessionUsername(user);
  const primaryCursus = Array.isArray(user.cursus)
    ? user.cursus.find((item) => String(item.cursus_session_id || "") === String(user.primary_cursus_session_id || "")) || user.cursus[0]
    : null;
  res.set({
    "X-User-ID": String(user.id || user.sub || user.user_id || ""),
    "X-User-Email": String(user.email || ""),
    "X-User-Name": String(username),
    "X-User-Username": String(username),
    "X-User-Git-Username": String(user.git_username || ""),
    "X-User-Cursus-ID": String(user.primary_cursus_id || primaryCursus?.cursus_id || ""),
    "X-User-Cursus-Session-ID": String(user.primary_cursus_session_id || primaryCursus?.cursus_session_id || ""),
    "X-User-Cursus-Role": String(primaryCursus?.role || ""),
    "X-User-Photo": String(user.picture || user.photo_url || "")
  });
  res.sendStatus(200);
});
app.get("/auth/login-page", (req, res) => {
  const current = req.oauthConfig;
  if (!current.enabled) return res.status(503).send(brandedPage("Login unavailable", `<h1>${h(current.login_page_title)}</h1><p class="error">1122 Intranet login has not been enabled by a campus administrator.</p>`));
  const redirect = String(req.query.redirect || "/");
  res.send(brandedPage(current.login_page_title, `<h1>Welcome to ${h(current.login_page_title)}</h1><p>Enter the campus securely using your 1122 Intranet account.</p><a class="button" href="/auth/login?redirect=${encodeURIComponent(redirect)}">${h(current.login_button_label)}</a>`));
});
app.get("/auth/login", (req, res) => {
  const current = req.oauthConfig;
  if (!current.enabled || !current.client_id) return res.redirect(publicUrl(current, "/auth/login-page"));
  const state = crypto.randomBytes(24).toString("hex");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const redirect = safeRelativeRedirect(req.query.redirect);
  const redirectUri = normalizeRedirectUri(current.redirect_uri, derivedRedirectUri());
  pkceStore.set(state, {
    codeVerifier,
    redirect,
    createdAt: Date.now(),
    redirectUrl: redirectUri,
    scopes: current.scopes,
    configFingerprint: oauthConfigFingerprint(current),
    expires: Date.now() + 10 * 60 * 1000
  });
  try {
    res.redirect(authorizationUrl(current, {
      response_type: "code",
      client_id: current.client_id,
      redirect_uri: redirectUri,
      scope: current.scopes,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256"
    }));
  } catch (error) {
    pkceStore.delete(state);
    oauthFailure(req, res, "authorize_url_invalid", "Campus login is temporarily unavailable.", {
      authorization_url: maskUrl(current.authorization_url),
      message: error.message
    });
  }
});
app.get("/oauth/callback", async (req, res) => {
  const current = req.oauthConfig;
  const { code, state, error, error_description } = req.query;
  if (error) return oauthFailure(req, res, "callback_error", `Authentication with 1122 Intranet failed: ${error_description || error}`, {
    error,
    error_description
  });
  if (!code || !state) return oauthFailure(req, res, "callback_missing_params", "Missing OAuth callback parameters", { code: Boolean(code), state: Boolean(state) });
  const pending = pkceStore.get(String(state || ""));
  if (!pending) return oauthFailure(req, res, "callback_state_mismatch", "Authentication with 1122 Intranet failed: state mismatch or expired login request.");
  if (pending.expires < Date.now()) {
    pkceStore.delete(String(state));
    return oauthFailure(req, res, "callback_expired", "Authentication with 1122 Intranet failed: the login request expired. Please try again.");
  }
  if (pending.configFingerprint !== oauthConfigFingerprint(current)) {
    pkceStore.delete(String(state));
    return oauthFailure(req, res, "callback_config_changed", "OAuth configuration changed during login. Please start again.", {
      client_id: current.client_id,
      redirect_uri: current.redirect_uri,
      authorization_url: maskUrl(current.authorization_url),
      token_url: maskUrl(current.token_url)
    });
  }
  pkceStore.delete(String(state));
  try {
    const redirectUri = normalizeRedirectUri(current.redirect_uri, derivedRedirectUri());
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: String(code),
      redirect_uri: redirectUri,
      code_verifier: pending.codeVerifier
    });
    const tokenHeaders = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    if (current.token_endpoint_auth_method === "client_secret_basic") {
      tokenHeaders.authorization = `Basic ${Buffer.from(`${current.client_id}:${current.client_secret}`).toString("base64")}`;
    } else if (current.token_endpoint_auth_method === "client_secret_post" && current.client_secret) {
      tokenBody.set("client_id", current.client_id);
      tokenBody.set("client_secret", current.client_secret);
    } else {
      tokenBody.set("client_id", current.client_id);
    }
    let tokenResponse;
    try {
      tokenResponse = await axios.post(current.token_url, tokenBody.toString(), {
        headers: tokenHeaders,
        timeout: 15000,
        validateStatus: () => true
      });
    } catch (error) {
      return oauthFailure(req, res, "token_endpoint_network_error", "Authentication with 1122 Intranet failed: the token endpoint could not be reached.", {
        ...tokenExchangeDetails(current, redirectUri), message: error.message, code: error.code
      });
    }
    if (tokenResponse.status < 200 || tokenResponse.status >= 300) {
      return oauthFailure(req, res, "token_endpoint_failed", "Authentication with 1122 Intranet failed: token exchange was rejected by the OAuth provider.", {
        status: tokenResponse.status,
        ...providerFailureDetails(tokenResponse.data),
        ...tokenExchangeDetails(current, redirectUri)
      });
    }
    const { accessToken } = parseTokenResponse(tokenResponse.data);
    if (!accessToken) {
      return oauthFailure(req, res, "token_missing_access_token", "Authentication with 1122 Intranet failed: the OAuth token response did not include an access token.", {
        response_keys: tokenResponse.data && typeof tokenResponse.data === "object" ? Object.keys(tokenResponse.data) : typeof tokenResponse.data
      });
    }
    let userResponse;
    try {
      userResponse = await axios.get(current.user_info_url, {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        timeout: 15000,
        validateStatus: () => true
      });
    } catch (error) {
      return oauthFailure(req, res, "userinfo_endpoint_network_error", "Authentication with 1122 Intranet failed: the user profile endpoint could not be reached.", {
        endpoint: maskUrl(current.user_info_url), message: error.message, code: error.code
      });
    }
    if (userResponse.status < 200 || userResponse.status >= 300) {
      return oauthFailure(req, res, "userinfo_failed", "Authentication with 1122 Intranet failed: the user profile endpoint rejected the access token.", {
        status: userResponse.status,
        response: userResponse.data
      });
    }
    const profile = normalizeUserProfile(userResponse.data);
    if (!profile.externalId) {
      return oauthFailure(req, res, "userinfo_missing_subject", "Authentication with 1122 Intranet failed: the provider did not return a user identifier.");
    }
    if (!profile.email) {
      return oauthFailure(req, res, "userinfo_missing_email", "Authentication with 1122 Intranet failed: the provider did not return an email address.");
    }
    if (!profile.username) {
      return oauthFailure(req, res, "userinfo_missing_username", "Authentication with 1122 Intranet failed: the OAuth profile did not return a usable username.");
    }
    const sessionUser = {
      id: profile.externalId,
      sub: profile.externalId,
      user_id: profile.externalId,
      email: profile.email,
      name: profile.name || profile.username || profile.email,
      full_name: profile.name || profile.username || profile.email,
      username: profile.username,
      preferred_username: profile.preferred_username || profile.username,
      git_username: profile.git_username,
      primary_cursus_session_id: profile.primary_cursus_session_id,
      primary_cursus_id: profile.primary_cursus_id,
      cursus: profile.cursus,
      picture: profile.photo,
      photo_url: profile.photo,
      external_id: profile.externalId,
      provider: "1122-intranet"
    };
    let userStatus = "active";
    if (process.env.ADMIN_INTERNAL_URL && process.env.ADMIN_INTERNAL_TOKEN) {
      let saved;
      try {
        saved = await axios.post(`${process.env.ADMIN_INTERNAL_URL}/internal/campus-users/upsert`, sessionUser, {
          headers: { "x-admin-internal-token": process.env.ADMIN_INTERNAL_TOKEN, "content-type": "application/json" },
          timeout: 5000,
          validateStatus: () => true
        });
      } catch (error) {
        return oauthFailure(req, res, "admin_sync_network_error", "Authentication with 1122 Intranet failed: the campus profile could not be synchronized.", {
          endpoint: maskUrl(process.env.ADMIN_INTERNAL_URL), message: error.message, code: error.code
        });
      }
      if (saved.status < 200 || saved.status >= 300) {
        return oauthFailure(req, res, "admin_upsert_failed", "Authentication with 1122 Intranet failed: the campus profile could not be synchronized.", {
          status: saved.status,
          response: saved.data
        });
      }
      userStatus = saved.data?.status || "active";
    }
    req.session.regenerate((error) => {
      if (error) return oauthFailure(req, res, "session_regenerate_failed", "Authentication succeeded, but the campus session could not be created.", { message: error.message });
      req.session.user_data = sessionUser;
      req.session.user_status = userStatus;
      req.session.oauth_config_fingerprint = oauthConfigFingerprint(current);
      req.session.save((saveError) => {
        if (saveError) return oauthFailure(req, res, "session_save_failed", "Authentication succeeded, but the campus session could not be saved.", { message: saveError.message });
        return res.redirect(publicUrl(current, safeRelativeRedirect(pending.redirect)));
      });
    });
  } catch (error) {
    const response = error.response ? {
      status: error.response.status,
      data: error.response.data
    } : null;

    return oauthFailure(req, res, "callback_exception", "Authentication with 1122 Intranet failed: unexpected callback error.", {
      message: error.message,
      response,
      code: error.code
    });
  }
});
app.get("/api/current-user", (req, res) => req.session.user_data ? res.json({ ...req.session.user_data, status: req.session.user_status }) : res.sendStatus(401));
app.get("/debug/session", (req, res) => res.json({ authenticated: Boolean(req.session.user_data), user: req.session.user_data || null, oauthEnabled: Boolean(req.oauthConfig.enabled) }));
app.get("/logout", (req, res) => req.session.destroy(() => res.redirect(publicUrl(req.oauthConfig, "/auth/login-page"))));
app.get("/error", (req, res) => res.status(400).send(brandedPage("Login error", `<h1>We could not sign you in</h1><p class="error">${h(req.query.message || req.query.error || "An unexpected authentication error occurred.")}</p><a class="button" href="/auth/login-page">Return to 1122 login</a>`)));
app.get("/", (req, res) => res.redirect(req.session.user_data ? publicUrl(req.oauthConfig, "/") : "/auth/login-page"));

setInterval(() => { const now = Date.now(); for (const [key, value] of pkceStore) if (value.expires < now) pkceStore.delete(key); }, 60_000).unref();
if (require.main === module) app.listen(PORT, "0.0.0.0", () => console.log(`1122 OAuth guard listening on ${PORT}; admin config: ${CONFIG_PATH}`));
app.locals.pkceStore = pkceStore;
app.locals.resolvedConfig = resolvedConfig;
app.locals.oauthConfigFingerprint = oauthConfigFingerprint;
app.locals.normalizeUserProfile = normalizeUserProfile;
app.locals.resolveOAuthUsername = resolveOAuthUsername;
app.locals.resolveSessionUsername = resolveSessionUsername;
module.exports = app;
