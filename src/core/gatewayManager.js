"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const DEFAULT_URL = "http://127.0.0.1:15888";
const DEFAULT_PASSPHRASE = "hummingbot";

/**
 * Locate and auto-start bundled Hummingbot Gateway (HTTP --dev).
 * Blank Windows: uses packaged runtime-node\\node.exe (no system Node required).
 */
class GatewayManager {
  /**
   * @param {{
   *   appRoot: string,
   *   resourcesPath: string,
   *   userDataPath: string,
   *   passphrase?: string,
   *   baseUrl?: string,
   * }} opts
   */
  constructor(opts) {
    this.appRoot = opts.appRoot;
    this.resourcesPath = opts.resourcesPath;
    this.userDataPath = opts.userDataPath;
    this.passphrase = opts.passphrase || DEFAULT_PASSPHRASE;
    this.baseUrl = (opts.baseUrl || DEFAULT_URL).replace(/\/$/, "");
    /** @type {import('child_process').ChildProcess|null} */
    this.child = null;
    this.lastError = "";
    this.startedAt = "";
  }

  /**
   * Candidate roots for vendor gateway (packaged runtime preferred).
   */
  resolveGatewayRoot() {
    const candidates = [
      path.join(this.resourcesPath, "gateway"),
      path.join(this.appRoot, "vendor", "gateway-pack"),
      path.join(this.appRoot, "vendor", "gateway"),
      path.join(this.appRoot, "vendor", "gw-flat2"),
      path.join(this.appRoot, "vendor", "gw-flat"),
      path.join(this.appRoot, "..", "vendor", "gateway"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(path.join(p, "dist", "index.js"))) return p;
      if (fs.existsSync(path.join(p, "package.json"))) return p;
    }
    return null;
  }

  /**
   * Prefer bundled Node for blank Windows; fall back to PATH node.
   */
  resolveNodeBinary() {
    const candidates = [
      path.join(this.resourcesPath, "runtime-node", "node.exe"),
      path.join(this.appRoot, "vendor", "runtime-node", "node.exe"),
      path.join(this.appRoot, "..", "vendor", "runtime-node", "node.exe"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return process.platform === "win32" ? "node.exe" : "node";
  }

  /**
   * Windows-friendly Gateway prep: fix template path expected by dist build,
   * and seed conf/ from templates when missing.
   * @param {string} root
   */
  _ensureConf(root) {
    const srcTemplates = path.join(root, "src", "templates");
    const distSrcTemplates = path.join(root, "dist", "src", "templates");
    if (
      fs.existsSync(srcTemplates) &&
      (!fs.existsSync(path.join(distSrcTemplates, "root.yml")) ||
        !fs.existsSync(path.join(distSrcTemplates, "server.yml")))
    ) {
      this._copyDir(srcTemplates, distSrcTemplates);
    }

    const conf = path.join(root, "conf");
    const src = fs.existsSync(distSrcTemplates)
      ? distSrcTemplates
      : fs.existsSync(srcTemplates)
        ? srcTemplates
        : null;
    if (!src) return;
    if (!fs.existsSync(conf)) fs.mkdirSync(conf, { recursive: true });
    for (const name of ["server.yml", "root.yml", "apiKeys.yml"]) {
      const from = path.join(src, name);
      const to = path.join(conf, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.copyFileSync(from, to);
    }
    for (const sub of ["chains", "connectors", "tokens", "pools", "namespace"]) {
      const from = path.join(src, sub);
      const to = path.join(conf, sub);
      if (!fs.existsSync(from)) continue;
      if (!fs.existsSync(to)) this._copyDir(from, to);
    }
  }

  _copyDir(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
      const s = path.join(from, ent.name);
      const d = path.join(to, ent.name);
      if (ent.isDirectory()) this._copyDir(s, d);
      else fs.copyFileSync(s, d);
    }
  }

  /**
   * Windows junctions are absolute. After copying win-unpacked to another PC/path,
   * they still point at the build machine. Remap into this gateway root when needed.
   * @param {string} root
   */
  _repairJunctions(root) {
    const nm = path.join(root, "node_modules");
    if (!fs.existsSync(nm)) return { fixed: 0, skipped: true };
    const probe = path.join(nm, "ajv");
    try {
      if (fs.existsSync(probe)) {
        const cur = fs.readlinkSync(probe);
        const abs = path.isAbsolute(cur)
          ? cur
          : path.resolve(path.dirname(probe), cur);
        if (
          abs.toLowerCase().startsWith(root.toLowerCase() + path.sep) &&
          fs.existsSync(abs)
        ) {
          return { fixed: 0, ok: true };
        }
      }
    } catch {
      /* need repair */
    }

    /** @type {string[]} */
    const links = [];
    const walk = (dir) => {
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
        if (st.isSymbolicLink()) {
          links.push(full);
          continue;
        }
        if (st.isDirectory()) walk(full);
      }
    };
    walk(nm);

    const rootNorm = path.normalize(root);
    let fixed = 0;
    for (const linkPath of links) {
      let cur;
      try {
        cur = fs.readlinkSync(linkPath);
      } catch {
        continue;
      }
      let abs = path.isAbsolute(cur)
        ? cur
        : path.resolve(path.dirname(linkPath), cur);
      abs = path.normalize(abs);
      if (
        abs.toLowerCase().startsWith(rootNorm.toLowerCase() + path.sep) &&
        fs.existsSync(abs)
      ) {
        continue;
      }
      const marker = `${path.sep}node_modules${path.sep}`;
      const idx = abs.toLowerCase().indexOf(marker.toLowerCase());
      if (idx < 0) continue;
      const next = path.join(rootNorm, abs.slice(idx + 1));
      if (!fs.existsSync(next)) continue;
      try {
        fs.rmSync(linkPath, { recursive: true, force: true });
        fs.symlinkSync(next, linkPath, "junction");
        fixed += 1;
      } catch {
        /* ignore single failure */
      }
    }
    return { fixed, ok: true };
  }

  async ping() {
    try {
      const r = await fetch(`${this.baseUrl}/`, {
        method: "GET",
        signal: AbortSignal.timeout(4000),
      });
      const data = await r.json();
      return String(data.status || "").toLowerCase() === "ok";
    } catch {
      return false;
    }
  }

  /**
   * @param {string} method
   * @param {string} apiPath
   * @param {object} [jsonBody]
   * @param {Record<string, string|number|boolean|undefined|null>} [query]
   */
  async request(method, apiPath, jsonBody, query) {
    let url = `${this.baseUrl}${apiPath}`;
    if (query && typeof query === "object") {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === "") continue;
        qs.set(k, String(v));
      }
      const s = qs.toString();
      if (s) url += (apiPath.includes("?") ? "&" : "?") + s;
    }
    const r = await fetch(url, {
      method,
      headers: jsonBody ? { "Content-Type": "application/json" } : undefined,
      body: jsonBody ? JSON.stringify(jsonBody) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    let data;
    try {
      data = await r.json();
    } catch {
      data = { raw: await r.text() };
    }
    if (r.status >= 400) {
      const msg =
        data && typeof data === "object"
          ? data.message || data.error || JSON.stringify(data)
          : String(data);
      throw new Error(`Gateway ${r.status}: ${msg}`);
    }
    return data;
  }

  status() {
    return {
      root: this.resolveGatewayRoot(),
      node: this.resolveNodeBinary(),
      online: false,
      baseUrl: this.baseUrl,
      runningChild: Boolean(this.child && !this.child.killed),
      lastError: this.lastError,
      startedAt: this.startedAt,
    };
  }

  async ensureStarted() {
    if (await this.ping()) {
      return { ok: true, already: true };
    }
    const root = this.resolveGatewayRoot();
    if (!root) {
      this.lastError = "未找到内嵌 Gateway";
      return { ok: false, error: this.lastError };
    }

    const distEntry = path.join(root, "dist", "index.js");
    if (!fs.existsSync(distEntry)) {
      this.lastError = `Gateway 未编译：缺少 ${distEntry}`;
      return { ok: false, error: this.lastError };
    }

    const nodeBin = this.resolveNodeBinary();
    if (nodeBin.endsWith("node.exe") || nodeBin.includes(path.sep)) {
      if (!fs.existsSync(nodeBin)) {
        this.lastError = `未找到内嵌 Node：${nodeBin}`;
        return { ok: false, error: this.lastError };
      }
    }

    const logDir = path.join(this.userDataPath, "gateway-logs");
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "gateway-stdout.log");
    const out = fs.openSync(logFile, "a");

    this._ensureConf(root);
    try {
      this._repairJunctions(root);
    } catch (e) {
      this.lastError = `Gateway 依赖重链失败：${e.message || e}`;
    }
    const confDir = path.join(root, "conf");
    if (!fs.existsSync(confDir)) fs.mkdirSync(confDir, { recursive: true });

    const args = [distEntry, `--passphrase=${this.passphrase}`, "--dev"];

    try {
      // Absolute node path + no shell: blank Windows friendly
      this.child = spawn(nodeBin, args, {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || ""}`,
          START_SERVER: "true",
          GATEWAY_TEST_MODE: "dev",
          GATEWAY_PORT: "15888",
          GATEWAY_PASSPHRASE: this.passphrase,
        },
        stdio: ["ignore", out, out],
        windowsHide: true,
        shell: false,
      });
      this.startedAt = new Date().toISOString();
      this.child.on("exit", (code) => {
        this.lastError = `Gateway 进程退出 code=${code}`;
        this.child = null;
      });
    } catch (e) {
      this.lastError = String(e.message || e);
      return { ok: false, error: this.lastError };
    }

    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      if (await this.ping()) {
        this.lastError = "";
        return { ok: true, started: true, root, node: nodeBin, logFile };
      }
      if (!this.child) {
        return { ok: false, error: this.lastError || "Gateway 进程已退出", logFile };
      }
    }
    this.lastError = "Gateway 启动超时（仍离线）";
    return { ok: false, error: this.lastError, logFile };
  }

  stop() {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        /* ignore */
      }
      this.child = null;
    }
  }
}

module.exports = { GatewayManager, DEFAULT_URL, DEFAULT_PASSPHRASE };
