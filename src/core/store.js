"use strict";

const fs = require("fs");
const path = require("path");
const { safeStorage } = require("electron");

/**
 * Local encrypted credential store (OS keychain via Electron safeStorage).
 * Supports multiple CEX exchanges (binance / okx).
 */

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

class LocalStore {
  /**
   * @param {string} userDataPath
   */
  constructor(userDataPath) {
    this.dir = path.join(userDataPath, "local-store");
    this.file = path.join(this.dir, "credentials.json");
    ensureDir(this.dir);
  }

  _readRaw() {
    if (!fs.existsSync(this.file)) return { version: 2, exchanges: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return this._migrate(parsed);
    } catch {
      return { version: 2, exchanges: {} };
    }
  }

  /**
   * Migrate v1 single-exchange file → v2 multi-exchange.
   * @param {any} raw
   */
  _migrate(raw) {
    if (!raw || typeof raw !== "object") {
      return { version: 2, exchanges: {} };
    }
    if (raw.version === 2 && raw.exchanges && typeof raw.exchanges === "object") {
      return raw;
    }
    // v1: { exchange, api_key_enc, ... }
    if (raw.exchange && raw.api_key_enc) {
      const ex = String(raw.exchange).toLowerCase();
      return {
        version: 2,
        exchanges: {
          [ex]: {
            api_key_enc: raw.api_key_enc,
            api_secret_enc: raw.api_secret_enc,
            api_passphrase_enc: raw.api_passphrase_enc || "",
            label: raw.label || "",
            allow_withdraw: raw.allow_withdraw ? 1 : 0,
            bound_at: raw.bound_at || "",
            last_ok_at: raw.last_ok_at || "",
            meta: raw.meta || {},
          },
        },
      };
    }
    return { version: 2, exchanges: {} };
  }

  _writeRaw(obj) {
    ensureDir(this.dir);
    const payload = {
      version: 2,
      exchanges: (obj && obj.exchanges) || {},
    };
    fs.writeFileSync(this.file, JSON.stringify(payload, null, 2), "utf8");
  }

  /**
   * @param {string} plain
   */
  _encrypt(plain) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("当前系统无法使用安全存储，请检查 Windows 登录凭据");
    }
    return safeStorage.encryptString(plain).toString("base64");
  }

  /**
   * @param {string} b64
   */
  _decrypt(b64) {
    if (!b64) return "";
    const buf = Buffer.from(b64, "base64");
    return safeStorage.decryptString(buf);
  }

  /**
   * @param {string} exchange
   */
  _normEx(exchange) {
    return String(exchange || "binance")
      .trim()
      .toLowerCase();
  }

  /**
   * @param {string} exchange
   */
  hasExchange(exchange) {
    const ex = this._normEx(exchange);
    const raw = this._readRaw();
    const row = raw.exchanges && raw.exchanges[ex];
    return Boolean(row && row.api_key_enc && row.api_secret_enc);
  }

  /** @deprecated use hasExchange('binance') */
  hasBinance() {
    return this.hasExchange("binance");
  }

  /**
   * @param {string} exchange
   * @returns {{ apiKey: string, apiSecret: string, passphrase: string, label: string, allowWithdraw: boolean, boundAt: string } | null}
   */
  getSecrets(exchange) {
    const ex = this._normEx(exchange);
    const raw = this._readRaw();
    const row = raw.exchanges && raw.exchanges[ex];
    if (!row || !row.api_key_enc) return null;
    try {
      return {
        apiKey: this._decrypt(row.api_key_enc),
        apiSecret: this._decrypt(row.api_secret_enc),
        passphrase: row.api_passphrase_enc
          ? this._decrypt(row.api_passphrase_enc)
          : "",
        label: String(row.label || ""),
        allowWithdraw: Boolean(row.allow_withdraw),
        boundAt: String(row.bound_at || ""),
      };
    } catch (e) {
      throw new Error(`解密本地密钥失败：${e.message || e}`);
    }
  }

  /** @deprecated use getSecrets('binance') */
  getBinanceSecrets() {
    return this.getSecrets("binance");
  }

  /**
   * @param {string} exchange
   * @param {{ apiKey: string, apiSecret: string, passphrase?: string, label?: string, allowWithdraw?: boolean, meta?: object }} opts
   */
  saveExchange(exchange, opts) {
    const ex = this._normEx(exchange);
    const now = new Date().toISOString();
    const raw = this._readRaw();
    if (!raw.exchanges) raw.exchanges = {};
    /** @type {Record<string, any>} */
    const row = {
      api_key_enc: this._encrypt(String(opts.apiKey).trim()),
      api_secret_enc: this._encrypt(String(opts.apiSecret).trim()),
      label: String(opts.label || "").slice(0, 40),
      allow_withdraw: opts.allowWithdraw ? 1 : 0,
      bound_at: now,
      last_ok_at: now,
      meta: opts.meta || {},
    };
    if (opts.passphrase) {
      row.api_passphrase_enc = this._encrypt(String(opts.passphrase).trim());
    } else {
      row.api_passphrase_enc = "";
    }
    raw.exchanges[ex] = row;
    this._writeRaw(raw);
  }

  /** @deprecated use saveExchange('binance', opts) */
  saveBinance(opts) {
    this.saveExchange("binance", opts);
  }

  /**
   * @param {string} exchange
   */
  clearExchange(exchange) {
    const ex = this._normEx(exchange);
    const raw = this._readRaw();
    if (raw.exchanges && raw.exchanges[ex]) {
      delete raw.exchanges[ex];
      this._writeRaw(raw);
    }
  }

  /** @deprecated use clearExchange('binance') */
  clearBinance() {
    this.clearExchange("binance");
  }

  /**
   * @param {string} exchange
   * @param {object} [meta]
   */
  markOk(exchange, meta = {}) {
    const ex = this._normEx(exchange);
    const raw = this._readRaw();
    const row = raw.exchanges && raw.exchanges[ex];
    if (!row) return;
    row.last_ok_at = new Date().toISOString();
    row.meta = { ...(row.meta || {}), ...(meta || {}) };
    this._writeRaw(raw);
  }

  /**
   * @param {string|null|undefined} exchange
   * @returns {{ bound: boolean, exchange: string, maskedKey: string, label: string, allowWithdraw: boolean, boundAt: string, meta: object }}
   */
  status(exchange) {
    const empty = {
      bound: false,
      exchange: "",
      maskedKey: "",
      label: "",
      allowWithdraw: false,
      boundAt: "",
      meta: {},
    };
    if (!exchange) return empty;
    const ex = this._normEx(exchange);
    if (!this.hasExchange(ex)) {
      return { ...empty, exchange: ex };
    }
    const raw = this._readRaw();
    const row = raw.exchanges[ex];
    let masked = "****";
    try {
      const key = this._decrypt(row.api_key_enc);
      if (key.length > 8) masked = `${key.slice(0, 4)}…${key.slice(-4)}`;
    } catch {
      masked = "****";
    }
    return {
      bound: true,
      exchange: ex,
      maskedKey: masked,
      label: String(row.label || ""),
      allowWithdraw: Boolean(row.allow_withdraw),
      boundAt: String(row.bound_at || ""),
      meta: row.meta || {},
    };
  }
}

module.exports = { LocalStore };
