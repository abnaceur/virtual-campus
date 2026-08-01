const DEFAULT_MAP_SLUG = "1122-campus";
const DEFAULT_MAP_FILENAME = "map-1122-campus.json";
const LEGACY_START_ROOM_URLS = new Set([
  "/_/global/maps.1122.ae/starter/map.json",
  "/_/global/maps.1122.localhost/starter/map.json",
  "/_/global/workadventure.github.io/map-starter-kit/office.tmj"
]);

function defaultMapUrl() {
  const baseUrl = String(process.env.MAPS_PUBLIC_URL || "https://maps.1122.ae").replace(/\/$/, "");
  return `${baseUrl}/1122-maps/${DEFAULT_MAP_FILENAME}`;
}

function playPathFromMapUrl(mapUrl) {
  const url = new URL(mapUrl);
  return `/_/global/${url.host}${url.pathname}`;
}

module.exports = function seedDefaultMap(db) {
  const mapUrl = defaultMapUrl();
  const playPath = playPathFromMapUrl(mapUrl);
  const existing = db.prepare("SELECT * FROM maps WHERE slug = ?").get(DEFAULT_MAP_SLUG);
  const activeDefault = db.prepare(
    "SELECT id FROM maps WHERE is_default = 1 AND status = 'active' AND deleted_at IS NULL LIMIT 1"
  ).get();
  const makeDefault = !activeDefault || activeDefault.id === existing?.id;

  const seed = db.transaction(() => {
    if (makeDefault) db.prepare("UPDATE maps SET is_default = 0 WHERE is_default = 1").run();

    let mapId;
    if (existing) {
      db.prepare(`UPDATE maps
        SET name = ?, url = ?, play_path = ?, map_type = 'remote_map_url', map_url = ?,
            status = 'active', authentication_mandatory = 1, is_default = ?,
            description = ?, deleted_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`)
        .run("1122 Campus", mapUrl, playPath, mapUrl, makeDefault ? 1 : 0,
          "Main 1122 virtual campus map", existing.id);
      mapId = existing.id;
    } else {
      mapId = db.prepare(`INSERT INTO maps
        (name, slug, url, play_path, map_type, map_url, description, authentication_mandatory, is_default, status, priority)
        VALUES (?, ?, ?, ?, 'remote_map_url', ?, ?, 1, ?, 'active', 10)`)
        .run("1122 Campus", DEFAULT_MAP_SLUG, mapUrl, playPath, mapUrl,
          "Main 1122 virtual campus map", makeDefault ? 1 : 0).lastInsertRowid;
    }

    const startRoom = db.prepare("SELECT value FROM settings WHERE key = 'START_ROOM_URL'").get();
    if (makeDefault || !startRoom || LEGACY_START_ROOM_URLS.has(startRoom.value)) {
      db.prepare(`INSERT INTO settings (key, value, type, category)
        VALUES ('START_ROOM_URL', ?, 'string', 'maps')
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`)
        .run(playPath);
    }

    return mapId;
  });

  return seed();
};

module.exports.DEFAULT_MAP_SLUG = DEFAULT_MAP_SLUG;
module.exports.DEFAULT_MAP_FILENAME = DEFAULT_MAP_FILENAME;
