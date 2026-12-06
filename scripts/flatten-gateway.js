"use strict";

/**
 * Build vendor/gateway-pack for blank Windows:
 * - Copy real files from vendor/gateway
 * - Recreate directory links as Windows junctions (no admin / Developer Mode)
 * - Skip .git / test / coverage / docs
 *
 * Junctions work on stock Windows; file symlinks do not — Gateway deps are dirs.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const src = path.join(root, "vendor", "gateway");
const dstName = process.env.GW_FLAT_NAME || "gateway-pack";
const dst = path.join(root, "vendor", dstName);
const nodeBin =
  process.env.GW_NODE ||
  path.join(root, "vendor", "runtime-node", "node.exe");

/** Top-level-only skips under vendor/gateway (never apply inside node_modules). */
const SKIP_TOP = new Set([".git", "test", "coverage", ".husky", "docs", "scripts"]);

function rimraf(p) {
  if (!fs.existsSync(p)) return;
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 12 });
}

/** @type {{ linkPath: string, targetAbs: string }[]} */
const pendingLinks = [];

function copyRealTree(from, to) {
  let st;
  try {
    st = fs.lstatSync(from);
  } catch {
    return;
  }

  if (st.isSymbolicLink()) {
    let targetAbs;
    try {
      targetAbs = fs.realpathSync(from);
    } catch {
      return;
    }
    // Only record if target is inside src (pnpm layout)
    const relTarget = path.relative(src, targetAbs);
    if (relTarget.startsWith("..") || path.isAbsolute(relTarget)) {
      // external link — materialize as real copy
      const rst = fs.statSync(targetAbs);
      if (rst.isDirectory()) copyRealTreeDir(targetAbs, to, false);
      else {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(targetAbs, to);
      }
      return;
    }
    pendingLinks.push({ linkPath: to, targetAbs: path.join(dst, relTarget) });
    return;
  }

  if (st.isDirectory()) {
    copyRealTreeDir(from, to, false);
    return;
  }

  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/**
 * @param {string} from
 * @param {string} to
 * @param {boolean} isTop  true only for vendor/gateway immediate children
 */
function copyRealTreeDir(from, to, isTop) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (isTop && SKIP_TOP.has(name)) continue;
    if (name.endsWith(".map")) continue;
    const childFrom = path.join(from, name);
    const childTo = path.join(to, name);
    let st;
    try {
      st = fs.lstatSync(childFrom);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      copyRealTree(childFrom, childTo);
    } else if (st.isDirectory()) {
      copyRealTreeDir(childFrom, childTo, false);
    } else {
      fs.mkdirSync(path.dirname(childTo), { recursive: true });
      fs.copyFileSync(childFrom, childTo);
    }
  }
}

function ensureJunction(linkPath, targetAbs) {
  if (fs.existsSync(linkPath)) return;
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  if (!fs.existsSync(targetAbs)) {
    console.warn("skip link, missing target:", linkPath, "->", targetAbs);
    return;
  }
  const st = fs.statSync(targetAbs);
  if (!st.isDirectory()) {
    // file symlink — copy bytes (blank Windows cannot create file symlinks)
    fs.copyFileSync(targetAbs, linkPath);
    return;
  }
  try {
    fs.symlinkSync(targetAbs, linkPath, "junction");
  } catch (e) {
    // Fallback: full real copy
    console.warn("junction failed, copying:", linkPath, e.message);
    fs.cpSync(targetAbs, linkPath, { recursive: true, dereference: true });
  }
}

if (!fs.existsSync(path.join(src, "dist", "index.js"))) {
  console.error("vendor/gateway/dist missing");
  process.exit(1);
}

console.log("Building blank-Windows gateway-pack with junctions…");
console.log("  from", src);
console.log("  to  ", dst);
rimraf(dst);
fs.mkdirSync(path.dirname(dst), { recursive: true });
copyRealTreeDir(src, dst, true);

// deepest targets first so parents exist before dependents… actually targets are real dirs already.
// Create junctions; retry a few passes for links whose targets are also links materialized later.
for (let pass = 0; pass < 5; pass++) {
  let made = 0;
  const left = [];
  for (const item of pendingLinks) {
    if (fs.existsSync(item.linkPath)) continue;
    if (!fs.existsSync(item.targetAbs)) {
      left.push(item);
      continue;
    }
    ensureJunction(item.linkPath, item.targetAbs);
    if (fs.existsSync(item.linkPath)) made += 1;
    else left.push(item);
  }
  pendingLinks.length = 0;
  pendingLinks.push(...left);
  console.log(`link pass ${pass + 1}: made=${made}, left=${left.length}`);
  if (left.length === 0) break;
}

// Templates + conf
const tplSrc = path.join(src, "src", "templates");
if (fs.existsSync(tplSrc)) {
  fs.cpSync(tplSrc, path.join(dst, "dist", "src", "templates"), {
    recursive: true,
    dereference: true,
  });
  fs.cpSync(tplSrc, path.join(dst, "src", "templates"), {
    recursive: true,
    dereference: true,
  });
}
fs.mkdirSync(path.join(dst, "conf"), { recursive: true });

const must = [
  "dist/index.js",
  "node_modules/@fastify/rate-limit/package.json",
  "node_modules/fastify/package.json",
];
for (const rel of must) {
  const p = path.join(dst, rel);
  if (!fs.existsSync(p)) {
    console.error("Missing:", p);
    process.exit(1);
  }
}

// Module resolve smoke
const node = fs.existsSync(nodeBin) ? nodeBin : "node";
const smoke = spawnSync(
  node,
  [
    "-e",
    "const fs=require('fs');const p=require('path');process.env.START_SERVER='false';try{require('./dist/app');fs.writeFileSync(p.join(process.env.TMP||'.','gw-smoke-ok'),'1');console.log('SMOKE_OK')}catch(e){console.error(e.message);process.exit(1)}",
  ],
  {
    cwd: dst,
    encoding: "utf8",
    timeout: 90000,
    env: { ...process.env, START_SERVER: "false", GATEWAY_TEST_MODE: "dev" },
  }
);
if (!String(smoke.stdout || "").includes("SMOKE_OK")) {
  console.error("App load smoke failed:\n", smoke.stderr || smoke.stdout);
  process.exit(1);
}
console.log("SMOKE_OK");
console.log("OK", dst);
