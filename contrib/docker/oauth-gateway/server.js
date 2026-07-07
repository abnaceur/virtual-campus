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
  const domain = process.env.DOMAIN || process.env.PUBLIC_DOMAIN || "play.1122.ae";
  return `${publicScheme()}://${domain}/oauth/callback`;
}
function environmentConfig() {
  return {
    enabled: envBoolean(process.env.OAUTH_ENABLED, Boolean(process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID)),
    client_id: process.env.OAUTH_CLIENT_ID || process.env.OPENID_CLIENT_ID || "",
    client_secret: process.env.OAUTH_CLIENT_SECRET || process.env.OPENID_CLIENT_SECRET || "",
    authorization_url: process.env.OAUTH_AUTHORIZE_URL || "https://api.1122.ae/v1/oauth/authorize",
    token_url: process.env.OAUTH_TOKEN_URL || "https://api.1122.ae/v1/oauth/token",
    user_info_url: process.env.OAUTH_USERINFO_URL || "https://api.1122.ae/v1/oauth/userinfo",
    redirect_uri: process.env.OAUTH_REDIRECT_URI || derivedRedirectUri(),
    scopes: process.env.OAUTH_SCOPES || "openid profile email",
    public_domain: process.env.DOMAIN || "play.1122.ae",
    session_secret: process.env.SESSION_SECRET || "change-this-oauth-session-secret",
    session_domain: process.env.SESSION_DOMAIN || ".1122.ae",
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
function config() {
  try {
    if (fs.existsSync(CONFIG_PATH)) return { ...environmentConfig(), ...JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) };
  } catch (error) { console.error("Unable to read admin-managed OAuth configuration:", error.message); }
  return environmentConfig();
}
function normalizeRedirectUri(value, fallback) {
  const candidate = String(value || "").trim();
  return candidate || fallback;
}
function parseTokenResponse(data) {
  if (!data || typeof data !== "object") return { accessToken: "" };
  return {
    accessToken: data.access_token || data.accessToken || data.token || data?.data?.access_token || "",
    raw: data
  };
}
function normalizeUserProfile(profile) {
  const raw = profile && typeof profile === "object" ? profile : {};
  const externalId = String(raw.sub || raw.user_id || raw.id || raw.uuid || "").trim();
  const email = String(raw.email || raw.email_address || "").trim();
  const name = String(raw.name || raw.fullName || raw.full_name || raw.display_name || raw.preferred_username || "").trim();
  const photo = String(raw.picture || raw.avatar || raw.avatar_url || raw.photo_url || "").trim();
  return {
    externalId,
    email,
    name,
    photo,
    raw
  };
}
function oauthFailure(req, res, step, message, details = {}) {
  const sanitized = { ...details };
  delete sanitized.client_secret;
  delete sanitized.access_token;
  delete sanitized.refresh_token;
  delete sanitized.password;
  delete sanitized.code_verifier;
  console.error(`[oauth-gateway] ${step}: ${message}`, sanitized);
  return res.redirect(publicUrl(`/error?message=${encodeURIComponent(message)}`));
}
function publicUrl(pathname = "") {
  const current = config();
  const scheme = current.session_secure ? "https" : "http";
  return `${scheme}://${current.public_domain}${pathname}`;
}
function h(value = "") { return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
function brandedPage(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)} · 1122 Virtual Campus</title><meta name="description" content="1122 Virtual Campus"><link rel="icon" href="/public/favicon.png"><style>:root{font-family:Inter,system-ui,sans-serif;color:#15203a}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:22px;background:radial-gradient(circle at 20% 10%,#2874de,transparent 38%),linear-gradient(145deg,#0c162d,#1a315c)}main{width:min(100%,480px);padding:42px;background:#fffffff7;border:1px solid #ffffff45;border-radius:20px;box-shadow:0 25px 80px #03081770;text-align:center}.logo{width:145px;height:95px;object-fit:contain}h1{font-size:28px;margin:15px 0 9px}p{color:#667188;line-height:1.55}.button{display:block;margin-top:28px;padding:14px 20px;border-radius:9px;background:#1769ee;color:#fff;text-decoration:none;font-weight:750}.meta{margin-top:22px;font-size:11px;color:#8791a5}.error{color:#b92d42;background:#fdebed;border-radius:8px;padding:12px}</style></head><body><main><img class="logo" src="/public/1122-logo.png" alt="1122">${content}<div class="meta">1122 Academy · Secure campus access</div></main></body></html>`;
}

const initial = config();
app.set("trust proxy", 1);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(session({
  name: "1122.campus.sid", secret: initial.session_secret, resave: false, saveUninitialized: false,
  cookie: { secure: initial.session_secure, httpOnly: true, sameSite: "lax", domain: initial.session_domain || undefined, maxAge: 24 * 60 * 60 * 1000 }
}));
app.use("/public", express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => res.json({ status: "ok", service: "1122-oauth-guard", oauthEnabled: Boolean(config().enabled) }));
app.get("/auth/health", (_req, res) => res.json({ status: "ok", service: "1122-oauth-guard", oauthEnabled: Boolean(config().enabled) }));
app.get("/auth/verify", (req, res) => {
  const current = config();
  if (!current.enabled) return res.status(503).send(brandedPage("Login unavailable", `<h1>1122 Virtual Campus</h1><p class="error">Campus login is not configured yet. Please contact a 1122 platform administrator.</p>`));
  if (!req.session.user_data) {
    const original = req.get("x-forwarded-uri") || "/";
    return res.redirect(302, publicUrl(`/auth/login-page?redirect=${encodeURIComponent(original)}`));
  }
  if (req.session.user_status === "blocked" || req.session.user_status === "inactive") return res.status(403).send(brandedPage("Access blocked", `<h1>Campus access unavailable</h1><p class="error">Your 1122 Virtual Campus account is not active. Contact an administrator.</p>`));
  const user = req.session.user_data;
  res.set({ "X-User-ID": String(user.id || user.sub || user.user_id || ""), "X-User-Email": String(user.email || ""), "X-User-Name": String(user.name || user.full_name || ""), "X-User-Photo": String(user.picture || user.photo_url || "") });
  res.sendStatus(200);
});
app.get("/auth/login-page", (req, res) => {
  const current = config();
  if (!current.enabled) return res.status(503).send(brandedPage("Login unavailable", `<h1>${h(current.login_page_title)}</h1><p class="error">1122 Intranet login has not been enabled by a campus administrator.</p>`));
  const redirect = String(req.query.redirect || "/");
  res.send(brandedPage(current.login_page_title, `<h1>Welcome to ${h(current.login_page_title)}</h1><p>Enter the campus securely using your 1122 Intranet account.</p><a class="button" href="/auth/login?redirect=${encodeURIComponent(redirect)}">${h(current.login_button_label)}</a>`));
});
app.get("/auth/login", (req, res) => {
  const current = config();
  if (!current.enabled || !current.client_id) return res.redirect(publicUrl("/auth/login-page"));
  const state = crypto.randomBytes(24).toString("hex");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const redirect = String(req.query.redirect || "/");
  const redirectUri = normalizeRedirectUri(current.redirect_uri, derivedRedirectUri());
  pkceStore.set(state, {
    verifier,
    redirect,
    redirect_uri: redirectUri,
    scopes: current.scopes,
    expires: Date.now() + 10 * 60 * 1000
  });
  const query = new URLSearchParams({
    response_type: "code",
    client_id: current.client_id,
    redirect_uri: redirectUri,
    scope: current.scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256"
  });
  res.redirect(`${current.authorization_url}${current.authorization_url.includes("?") ? "&" : "?"}${query}`);
});
app.get("/oauth/callback", async (req, res) => {
  const current = config();
  if (req.query.error) return oauthFailure(req, res, "callback_error", `Authentication with 1122 Intranet failed: ${req.query.error_description || req.query.error}`, {
    error: req.query.error,
    error_description: req.query.error_description
  });
  if (!req.query.code) return oauthFailure(req, res, "callback_missing_code", "Authentication with 1122 Intranet failed: callback did not include an authorization code.");
  if (!req.query.state) return oauthFailure(req, res, "callback_missing_state", "Authentication with 1122 Intranet failed: callback did not include a state value.");
  const pending = pkceStore.get(String(req.query.state || ""));
  if (!pending) return oauthFailure(req, res, "callback_state_mismatch", "Authentication with 1122 Intranet failed: state mismatch or expired login request.");
  if (pending.expires < Date.now()) {
    pkceStore.delete(String(req.query.state));
    return oauthFailure(req, res, "callback_expired", "Authentication with 1122 Intranet failed: the login request expired. Please try again.");
  }
  pkceStore.delete(String(req.query.state));
  try {
    const redirectUri = normalizeRedirectUri(pending.redirect_uri || current.redirect_uri, derivedRedirectUri());
    if (current.redirect_uri && current.redirect_uri !== redirectUri) {
      console.warn("[oauth-gateway] redirect_uri mismatch between runtime config and login state; using login state value", {
        configured_redirect_uri: current.redirect_uri,
        state_redirect_uri: redirectUri
      });
    }
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: current.client_id,
      code: String(req.query.code),
      redirect_uri: redirectUri,
      code_verifier: pending.verifier
    });
    if (current.client_secret) tokenBody.set("client_secret", current.client_secret);
    const tokenResponse = await axios.post(current.token_url, tokenBody.toString(), {
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      timeout: 15000,
      validateStatus: () => true
    });
    if (tokenResponse.status < 200 || tokenResponse.status >= 300) {
      return oauthFailure(req, res, "token_endpoint_failed", "Authentication with 1122 Intranet failed: token exchange was rejected by the OAuth provider.", {
        status: tokenResponse.status,
        response: tokenResponse.data
      });
    }
    const { accessToken } = parseTokenResponse(tokenResponse.data);
    if (!accessToken) {
      return oauthFailure(req, res, "token_missing_access_token", "Authentication with 1122 Intranet failed: the OAuth token response did not include an access token.", {
        response_keys: tokenResponse.data && typeof tokenResponse.data === "object" ? Object.keys(tokenResponse.data) : typeof tokenResponse.data
      });
    }
    const userResponse = await axios.get(current.user_info_url, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      timeout: 15000,
      validateStatus: () => true
    });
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
    const sessionUser = {
      id: profile.externalId,
      sub: profile.externalId,
      user_id: profile.externalId,
      email: profile.email,
      name: profile.name || profile.email,
      full_name: profile.name || profile.email,
      picture: profile.photo,
      photo_url: profile.photo,
      external_id: profile.externalId,
      provider: "1122-intranet"
    };
    let userStatus = "active";
    if (process.env.ADMIN_INTERNAL_URL && process.env.ADMIN_INTERNAL_TOKEN) {
      const saved = await axios.post(`${process.env.ADMIN_INTERNAL_URL}/internal/campus-users/upsert`, sessionUser, {
        headers: { "x-admin-internal-token": process.env.ADMIN_INTERNAL_TOKEN, "content-type": "application/json" },
        timeout: 5000,
        validateStatus: () => true
      });
      if (saved.status < 200 || saved.status >= 300) {
        return oauthFailure(req, res, "admin_upsert_failed", "Authentication with 1122 Intranet failed: the campus profile could not be synchronized.", {
          status: saved.status,
          response: saved.data
        });
      }
      userStatus = saved.data.status;
    }
    req.session.regenerate((error) => {
      if (error) return res.redirect(publicUrl("/error?message=Unable to create a campus session."));
      req.session.user_data = sessionUser;
      req.session.user_status = userStatus;
      req.session.access_token = accessToken;
      req.session.save(() => res.redirect(publicUrl(pending.redirect.startsWith("/") ? pending.redirect : "/")));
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
app.get("/debug/session", (req, res) => res.json({ authenticated: Boolean(req.session.user_data), user: req.session.user_data || null, oauthEnabled: Boolean(config().enabled) }));
app.get("/logout", (req, res) => req.session.destroy(() => res.redirect(publicUrl("/auth/login-page"))));
app.get("/error", (req, res) => res.status(400).send(brandedPage("Login error", `<h1>We could not sign you in</h1><p class="error">${h(req.query.message || "An unexpected authentication error occurred.")}</p><a class="button" href="/auth/login-page">Return to 1122 login</a>`)));
app.get("/", (req, res) => res.redirect(req.session.user_data ? publicUrl("/") : "/auth/login-page"));

setInterval(() => { const now = Date.now(); for (const [key, value] of pkceStore) if (value.expires < now) pkceStore.delete(key); }, 60_000).unref();
if (require.main === module) app.listen(PORT, "0.0.0.0", () => console.log(`1122 OAuth guard listening on ${PORT}; admin config: ${CONFIG_PATH}`));
module.exports = app;
