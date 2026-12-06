"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

function safeSiteId(raw) {
  const s = String(raw || "")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return s || "pc-local";
}

/**
 * Stable PC client identity for bak indexing.
 * @param {string} userDataPath
 */
function loadOrCreateIdentity(userDataPath) {
  const file = path.join(userDataPath, "local-store", "identity.json");
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(file)) {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      if (j.site_id && j.site_host) return j;
    } catch {
      /* recreate */
    }
  }

  const host = safeSiteId(os.hostname() || "win");
  const machine = crypto
    .createHash("sha256")
    .update(`${os.hostname()}|${os.userInfo().username}|${os.arch()}`)
    .digest("hex")
    .slice(0, 8);
  const site_id = safeSiteId(`pc-${host}-${machine}`);
  const site_host = `pc.${host}.local`;
  const out = {
    site_id,
    site_host,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify(out, null, 2), "utf8");
  return out;
}

module.exports = { loadOrCreateIdentity, safeSiteId };
