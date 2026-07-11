const axios = require("axios");
const express = require("express");

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== "") ?? null;
}

function normalizeCursusClaims(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;

  const normalized = { ...payload };
  normalized.primary_cursus_session_id = firstDefined(
    payload.primary_cursus_session_id,
    payload.cursus_session_id,
    payload.primaryCursusSessionId,
    payload.cursusSessionId
  );
  normalized.primary_cursus_id = firstDefined(
    payload.primary_cursus_id,
    payload.cursus_id,
    payload.primaryCursusId,
    payload.cursusId
  );

  if (!Array.isArray(normalized.cursus)) {
    normalized.cursus = [];
  }

  return normalized;
}

function isCampusRoomPath(pathname) {
  return pathname.startsWith("/_/") || pathname.startsWith("/~/") || pathname.startsWith("/@/");
}

function normalizePostLoginRedirect(value) {
  const candidate = String(value || "/");

  try {
    const parsed = new URL(candidate, "http://oauth-guard.local");
    if (!isCampusRoomPath(parsed.pathname)) return candidate;

    return parsed.origin === "http://oauth-guard.local" ? "/" : `${parsed.origin}/`;
  } catch {
    return "/";
  }
}

const originalGet = axios.get.bind(axios);
axios.get = async function normalizedAxiosGet(url, config) {
  const response = await originalGet(url, config);
  const pathname = (() => {
    try {
      return new URL(String(url), "http://oauth-guard.local").pathname;
    } catch {
      return String(url || "");
    }
  })();

  if (pathname.endsWith("/userinfo") || pathname.endsWith("/v1/oauth/userinfo")) {
    response.data = normalizeCursusClaims(response.data);
  }

  return response;
};

const originalRedirect = express.response.redirect;
express.response.redirect = function normalizedOAuthRedirect(statusOrUrl, maybeUrl) {
  const hasStatus = typeof statusOrUrl === "number";
  const target = hasStatus ? maybeUrl : statusOrUrl;
  const normalizedTarget = this.req?.path === "/oauth/callback" ? normalizePostLoginRedirect(target) : target;

  return hasStatus
    ? originalRedirect.call(this, statusOrUrl, normalizedTarget)
    : originalRedirect.call(this, normalizedTarget);
};

module.exports = { isCampusRoomPath, normalizeCursusClaims, normalizePostLoginRedirect };
