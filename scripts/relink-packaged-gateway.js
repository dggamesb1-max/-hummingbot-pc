"use strict";

/**
 * After electron-builder copies vendor/gateway-pack → resources/gateway,
 * Windows junctions still point at the absolute vendor path on the build PC.
 * Blank Windows machines don't have that path → Gateway deps break.
 *
 * This script rewrites every junction under resources/gateway so targets stay
 * inside the packaged tree (same relative layout as gateway-pack).
 */
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const packGw = path.join(
  root,
  "release",
  "win-unpacked",
  "resources",
  "gateway"
);
const vendorGw = path.join(root, "vendor", "gateway-pack");

const gwRoot = process.env.GW_RELINK_ROOT
  ? path.resolve(process.env.GW_RELINK_ROOT)
  : packGw;

if (!fs.existsSync(path.join(gwRoot, "dist", "index.js"))) {
  console.error("Gateway pack missing:", gwRoot);
  process.exit(1);
}

const vendorAbs = fs.existsSync(vendorGw) ? fs.realpathSync(vendorGw) : vendorGw;
const packAbs = fs.realpathSync(gwRoot);

function walk(dir, out) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of ents) {
    const full = path.join(dir, ent.name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || (st.isDirectory() && (st.mode & 0o120000))) {
      // On Windows junctions report as directory + reparse; isSymbolicLink true for junctions in Node
      if (st.isSymbolicLink()) out.push(full);
      else {
        try {
          const attrs = fs.statSync(full);
          void attrs;
        } catch {
          /* ignore */
        }
      }
    }
    if (st.isSymbolicLink()) continue; // don't recurse into junction
    if (st.isDirectory()) walk(full, out);
  }
}

/** Collect junctions via lstat isSymbolicLink (covers Win junctions). */
function collectLinks(dir) {
  /** @type {string[]} */
  const links = [];
  walk(dir, links);
  return links;
}

function remapTarget(targetAbs) {
  const t = path.normalize(targetAbs);
  const v = path.normalize(vendorAbs);
  const p = path.normalize(packAbs);
  if (t.toLowerCase().startsWith(v.toLowerCase() + path.sep) || t.toLowerCase() === v.toLowerCase()) {
    return path.join(p, path.relative(v, t));
  }
  // already inside pack
  if (t.toLowerCase().startsWith(p.toLowerCase() + path.sep)) return t;
  return null;
}

const links = collectLinks(path.join(packAbs, "node_modules"));
let fixed = 0;
let skipped = 0;
let failed = 0;
let missingTarget = 0;

console.log("Relinking packaged Gateway junctions…");
console.log("  pack  ", packAbs);
console.log("  vendor", vendorAbs);
console.log("  links ", links.length);

for (const linkPath of links) {
  let current;
  try {
    current = fs.readlinkSync(linkPath);
  } catch {
    skipped += 1;
    continue;
  }
  // readlink may return absolute already
  let abs = current;
  if (!path.isAbsolute(abs)) abs = path.resolve(path.dirname(linkPath), abs);
  const next = remapTarget(abs);
  if (!next) {
    skipped += 1;
    continue;
  }
  if (path.normalize(abs).toLowerCase() === path.normalize(next).toLowerCase()) {
    skipped += 1;
    continue;
  }
  if (!fs.existsSync(next)) {
    missingTarget += 1;
    if (missingTarget <= 8) {
      console.warn("missing target:", linkPath, "->", next);
    }
    continue;
  }
  try {
    fs.rmSync(linkPath, { recursive: true, force: true });
    fs.symlinkSync(next, linkPath, "junction");
    fixed += 1;
  } catch (e) {
    failed += 1;
    if (failed <= 8) console.warn("relink fail:", linkPath, e.message);
  }
}

console.log(
  JSON.stringify({ fixed, skipped, failed, missingTarget, total: links.length }, null, 2)
);
if (failed > 0) process.exit(2);
console.log("RELINK_OK");
