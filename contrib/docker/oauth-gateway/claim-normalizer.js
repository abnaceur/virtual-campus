const axios = require("axios");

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

module.exports = { normalizeCursusClaims };
