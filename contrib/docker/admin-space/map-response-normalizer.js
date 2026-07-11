const express = require("express");

function globalMapUrlFromPlayUri(value) {
  try {
    const url = new URL(String(value || ""), "https://play.1122.localhost");
    const prefix = "/_/global/";
    if (!url.pathname.startsWith(prefix)) return null;

    const remainder = url.pathname.slice(prefix.length);
    const separator = remainder.indexOf("/");
    if (separator <= 0) return null;

    const host = remainder.slice(0, separator);
    const pathname = remainder.slice(separator + 1);
    if (!host || !pathname || host.includes("..") || pathname.includes("..")) return null;

    return `https://${host}/${pathname}`;
  } catch {
    return null;
  }
}

const originalJson = express.response.json;
express.response.json = function normalizeMapDetailsResponse(body) {
  if (this.req?.path !== "/api/map") return originalJson.call(this, body);

  const requestedMapUrl = globalMapUrlFromPlayUri(this.req.query?.playUri);
  const hasSessionContext = Boolean(
    this.req.query?.primary_cursus_session_id || this.req.get("x-user-cursus-session-id")
  );

  if (
    requestedMapUrl &&
    !hasSessionContext &&
    body &&
    typeof body === "object" &&
    typeof body.redirectUrl === "string"
  ) {
    return originalJson.call(this, {
      mapUrl: requestedMapUrl,
      wamUrl: null,
      authenticationMandatory: true,
      metadata: { source: "direct_global_map" }
    });
  }

  return originalJson.call(this, body);
};

module.exports = { globalMapUrlFromPlayUri };
