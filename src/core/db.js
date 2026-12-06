"use strict";

const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");

/**
 * Local SQLite (sql.js) — exported bytes are real SQLite for bak ingest.
 */
class LocalDb {
  /**
   * @param {string} userDataPath
   * @param {{ fernetKey: string }} opts
   */
  constructor(userDataPath, opts) {
    this.dir = path.join(userDataPath, "local-store");
    this.file = path.join(this.dir, "pc.db");
    this.fernetKey = opts.fernetKey;
    /** @type {import('sql.js').Database|null} */
    this.db = null;
    this._SQL = null;
  }

  async init() {
    if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
    this._SQL = await initSqlJs();
    if (fs.existsSync(this.file)) {
      const buf = fs.readFileSync(this.file);
      this.db = new this._SQL.Database(buf);
    } else {
      this.db = new this._SQL.Database();
    }
    this._migrate();
    this.persist();
    return this;
  }

  _migrate() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cex_credentials (
        user_id INTEGER NOT NULL,
        exchange TEXT NOT NULL,
        api_key_enc TEXT NOT NULL,
        api_secret_enc TEXT NOT NULL,
        api_passphrase_enc TEXT DEFAULT '',
        label TEXT,
        allow_withdraw INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        PRIMARY KEY (user_id, exchange)
      );
      CREATE TABLE IF NOT EXISTS custody_wallets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        wallet_kind TEXT NOT NULL,
        address TEXT NOT NULL,
        privkey_enc TEXT NOT NULL,
        is_main INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        retired_at TEXT,
        gateway_bound INTEGER NOT NULL DEFAULT 0,
        gateway_bound_at TEXT,
        bnb_balance TEXT DEFAULT '0',
        usdt_balance TEXT DEFAULT '0',
        eth_balance TEXT DEFAULT '0',
        eth_usdt_balance TEXT DEFAULT '0',
        base_balance TEXT DEFAULT '0',
        base_usdc_balance TEXT DEFAULT '0',
        sol_balance TEXT DEFAULT '0',
        sol_usdc_balance TEXT DEFAULT '0',
        balances_updated_at TEXT,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS dex_trades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        side TEXT,
        base_token TEXT,
        quote_token TEXT,
        amount_in TEXT,
        amount_out TEXT,
        tx_or_order TEXT,
        status TEXT,
        detail TEXT,
        created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS withdraw_whitelist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        label TEXT,
        asset TEXT,
        network TEXT,
        address TEXT NOT NULL,
        created_at TEXT
      );
    `);
    if (!this.getState("venue_id")) {
      this.setState("venue_id", "binance_spot");
    }
    if (!this.getState("terms_ok")) {
      this.setState("terms_ok", "0");
    }
    this._ensureCexPassphraseCol();
    this._migrateCustodySlots();
  }

  /** 1 main + up to 4 grace per wallet_kind (align SaaS). */
  static get CUSTODY_MAX_SLOTS() {
    return 5;
  }
  static get CUSTODY_MAX_GRACE() {
    return 4;
  }
  static get CUSTODY_ROTATE_COOLDOWN_DAYS() {
    return 7;
  }

  /** Locally configurable add-slot cooldown; default 7, 0 = off. */
  getCustodyAddCooldownDays() {
    const raw = this.getState("custody_add_cooldown_days");
    if (raw == null || raw === "") return LocalDb.CUSTODY_ROTATE_COOLDOWN_DAYS;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return LocalDb.CUSTODY_ROTATE_COOLDOWN_DAYS;
    return Math.min(365, Math.floor(n));
  }

  setCustodyAddCooldownDays(days) {
    const n = Number(days);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error("冷却天数须为 ≥0 的数字（0=关闭）");
    }
    this.setState("custody_add_cooldown_days", String(Math.min(365, Math.floor(n))));
    return this.getCustodyAddCooldownDays();
  }

  _tableCols(table) {
    try {
      const info = this.db.exec(`PRAGMA table_info(${table})`);
      const cols = (info[0] && info[0].values) || [];
      return cols.map((r) => String(r[1] || ""));
    } catch {
      return [];
    }
  }

  _migrateCustodySlots() {
    const names = this._tableCols("custody_wallets");
    if (!names.length) return;
    if (!names.includes("is_active")) {
      this.db.run(
        "ALTER TABLE custody_wallets ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1"
      );
    }
    if (!names.includes("status")) {
      this.db.run(
        "ALTER TABLE custody_wallets ADD COLUMN status TEXT NOT NULL DEFAULT 'active'"
      );
    }
    if (!names.includes("retired_at")) {
      this.db.run("ALTER TABLE custody_wallets ADD COLUMN retired_at TEXT");
    }
    // Sync legacy is_main → is_active/status
    this.db.run(
      `UPDATE custody_wallets
       SET is_active=1, status='active', retired_at=NULL
       WHERE is_main=1`
    );
    this.db.run(
      `UPDATE custody_wallets
       SET is_active=0,
           status=CASE
             WHEN COALESCE(status,'') IN ('retired') THEN 'retired'
             ELSE 'grace'
           END
       WHERE is_main=0`
    );
  }

  _all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    if (params.length) stmt.bind(params);
    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }

  _one(sql, params = []) {
    const rows = this._all(sql, params);
    return rows[0] || null;
  }

  _cooldownLeftDays(createdAt, cooldownDays) {
    const days = Number(cooldownDays);
    if (!days || days <= 0 || !createdAt) return 0;
    try {
      const t = new Date(createdAt);
      if (Number.isNaN(t.getTime())) return 0;
      const age = (Date.now() - t.getTime()) / 86400000;
      if (age < days) return Math.max(1, Math.ceil(days - age));
    } catch {
      return 0;
    }
    return 0;
  }

  _graceCount(walletKind) {
    const row = this._one(
      `SELECT COUNT(*) AS c FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=? AND is_main=0 AND status='grace'`,
      [walletKind]
    );
    return Number((row && row.c) || 0);
  }

  _enforceGraceCap(walletKind) {
    const maxGrace = LocalDb.CUSTODY_MAX_GRACE;
    const rows = this._all(
      `SELECT id FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=? AND is_main=0 AND status='grace'
       ORDER BY id DESC`,
      [walletKind]
    );
    const now = new Date().toISOString();
    for (const extra of rows.slice(maxGrace)) {
      this.db.run(
        `UPDATE custody_wallets
         SET status='retired', retired_at=COALESCE(retired_at, ?)
         WHERE id=?`,
        [now, extra.id]
      );
    }
  }

  _ensureCexPassphraseCol() {
    try {
      const info = this.db.exec("PRAGMA table_info(cex_credentials)");
      const cols = (info[0] && info[0].values) || [];
      const names = cols.map((r) => String(r[1] || ""));
      if (!names.includes("api_passphrase_enc")) {
        this.db.run(
          "ALTER TABLE cex_credentials ADD COLUMN api_passphrase_enc TEXT DEFAULT ''"
        );
      }
    } catch {
      /* ignore */
    }
  }

  persist() {
    const data = this.db.export();
    fs.writeFileSync(this.file, Buffer.from(data));
  }

  /** Snapshot bytes for bak push (consistent export). */
  snapshotBytes() {
    this.persist();
    return fs.readFileSync(this.file);
  }

  getState(key) {
    const stmt = this.db.prepare("SELECT value FROM app_state WHERE key=?");
    stmt.bind([key]);
    if (stmt.step()) {
      const row = stmt.getAsObject();
      stmt.free();
      return row.value;
    }
    stmt.free();
    return null;
  }

  setState(key, value) {
    this.db.run(
      "INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [key, String(value)]
    );
    this.persist();
  }

  getVenueId() {
    return this.getState("venue_id") || "binance_spot";
  }

  setVenueId(id) {
    this.setState("venue_id", id);
  }

  upsertCexCredentials({
    exchange = "binance",
    apiKeyEnc,
    apiSecretEnc,
    apiPassphraseEnc = "",
    label = "",
    allowWithdraw = 0,
  }) {
    const now = new Date().toISOString();
    const ex = String(exchange || "binance").trim().toLowerCase();
    this.db.run(
      `INSERT INTO cex_credentials(
        user_id, exchange, api_key_enc, api_secret_enc, api_passphrase_enc, label, allow_withdraw, created_at, updated_at
      ) VALUES (1,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id, exchange) DO UPDATE SET
        api_key_enc=excluded.api_key_enc,
        api_secret_enc=excluded.api_secret_enc,
        api_passphrase_enc=excluded.api_passphrase_enc,
        label=excluded.label,
        allow_withdraw=excluded.allow_withdraw,
        updated_at=excluded.updated_at`,
      [
        ex,
        apiKeyEnc,
        apiSecretEnc,
        apiPassphraseEnc || "",
        label,
        allowWithdraw ? 1 : 0,
        now,
        now,
      ]
    );
    this.persist();
  }

  clearCexCredentials(exchange = "binance") {
    const ex = String(exchange || "binance").trim().toLowerCase();
    this.db.run("DELETE FROM cex_credentials WHERE user_id=1 AND exchange=?", [
      ex,
    ]);
    this.persist();
  }

  hasCex(exchange = "binance") {
    const ex = String(exchange || "binance").trim().toLowerCase();
    const stmt = this.db.prepare(
      "SELECT 1 AS x FROM cex_credentials WHERE user_id=1 AND exchange=? LIMIT 1"
    );
    stmt.bind([ex]);
    const ok = stmt.step();
    stmt.free();
    return ok;
  }

  getCexRow(exchange = "binance") {
    const ex = String(exchange || "binance").trim().toLowerCase();
    const stmt = this.db.prepare(
      "SELECT * FROM cex_credentials WHERE user_id=1 AND exchange=? LIMIT 1"
    );
    stmt.bind([ex]);
    if (!stmt.step()) {
      stmt.free();
      return null;
    }
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }

  addTrade(row) {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO dex_trades(
        user_id, side, base_token, quote_token, amount_in, amount_out, tx_or_order, status, detail, created_at
      ) VALUES (1,?,?,?,?,?,?,?,?,?)`,
      [
        row.side,
        row.base_token,
        row.quote_token,
        row.amount_in,
        row.amount_out || "",
        row.tx_or_order || "",
        row.status || "ok",
        (row.detail || "").slice(0, 800),
        now,
      ]
    );
    this.persist();
  }

  listTrades(limit = 50) {
    const stmt = this.db.prepare(
      "SELECT * FROM dex_trades WHERE user_id=1 ORDER BY id DESC LIMIT ?"
    );
    stmt.bind([limit]);
    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }

  listWhitelist() {
    const stmt = this.db.prepare(
      "SELECT * FROM withdraw_whitelist WHERE user_id=1 ORDER BY id DESC"
    );
    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }

  addWhitelist({ label, asset, network, address }) {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO withdraw_whitelist(user_id,label,asset,network,address,created_at)
       VALUES (1,?,?,?,?,?)`,
      [label || "", asset || "", network || "", address, now]
    );
    this.persist();
  }

  deleteWhitelist(id) {
    this.db.run("DELETE FROM withdraw_whitelist WHERE user_id=1 AND id=?", [
      id,
    ]);
    this.persist();
  }

  /** Main custody wallet for kind, or null. */
  getMainWallet(walletKind) {
    return this._one(
      `SELECT * FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=? AND is_main=1
       ORDER BY id DESC LIMIT 1`,
      [walletKind]
    );
  }

  getWalletById(id) {
    return this._one(
      `SELECT * FROM custody_wallets WHERE user_id=1 AND id=?`,
      [Number(id)]
    );
  }

  /** Main + grace slots (exclude retired). */
  listWalletSlots(walletKind) {
    return this._all(
      `SELECT * FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=?
         AND (is_main=1 OR status='grace')
       ORDER BY is_main DESC, id DESC`,
      [walletKind]
    );
  }

  walletSlotSummary(walletKind) {
    const slots = this.listWalletSlots(walletKind);
    const main = slots.find((s) => Number(s.is_main) === 1) || null;
    const grace = slots.filter((s) => Number(s.is_main) !== 1);
    const latest = this._one(
      `SELECT created_at FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=?
       ORDER BY id DESC LIMIT 1`,
      [walletKind]
    );
    const cooldownDays = this.getCustodyAddCooldownDays();
    const cooldownLeft = this._cooldownLeftDays(
      latest && latest.created_at,
      cooldownDays
    );
    return {
      wallet_kind: walletKind,
      main,
      grace,
      slots,
      grace_count: grace.length,
      max_grace: LocalDb.CUSTODY_MAX_GRACE,
      max_slots: LocalDb.CUSTODY_MAX_SLOTS,
      cooldown_days: cooldownDays,
      cooldown_left_days: cooldownLeft,
      can_add: Boolean(main) && cooldownLeft === 0,
    };
  }

  /** First-time main wallet for a kind. */
  insertWallet({ walletKind, address, privkeyEnc }) {
    if (this.getMainWallet(walletKind)) {
      throw new Error(
        walletKind === "solana"
          ? "Solana 主地址已存在，请用「添加新地址」"
          : "EVM 主地址已存在，请用「添加新地址」"
      );
    }
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO custody_wallets(
        user_id, wallet_kind, address, privkey_enc,
        is_main, is_active, status, gateway_bound, created_at
      ) VALUES (1,?,?,?,1,1,'active',0,?)`,
      [walletKind, address, privkeyEnc, now]
    );
    this.persist();
    return this.getMainWallet(walletKind);
  }

  /** Add a grace (transition) slot. Requires an existing main. */
  addWalletSlot({ walletKind, address, privkeyEnc, cooldownDays }) {
    const kind = walletKind === "solana" ? "solana" : "evm";
    const main = this.getMainWallet(kind);
    if (!main) {
      throw new Error("暂无主地址，请先生成托管地址");
    }
    const cd =
      cooldownDays == null
        ? this.getCustodyAddCooldownDays()
        : Number(cooldownDays);
    const latest = this._one(
      `SELECT created_at FROM custody_wallets
       WHERE user_id=1 AND wallet_kind=?
       ORDER BY id DESC LIMIT 1`,
      [kind]
    );
    const left = this._cooldownLeftDays(latest && latest.created_at, cd);
    if (left) {
      throw new Error(`添加冷却中，约 ${left} 天后再试（冷却 ${cd} 天）`);
    }
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO custody_wallets(
        user_id, wallet_kind, address, privkey_enc,
        is_main, is_active, status, gateway_bound, created_at
      ) VALUES (1,?,?,?,0,0,'grace',0,?)`,
      [kind, address, privkeyEnc, now]
    );
    this._enforceGraceCap(kind);
    this.persist();
    return this.walletSlotSummary(kind);
  }

  /**
   * Promote a grace wallet to main; old main → grace.
   * Clears gateway_bound on both (must rebind).
   */
  setMainWallet(walletId) {
    const target = this.getWalletById(walletId);
    if (!target) throw new Error("地址不存在");
    const kind = String(target.wallet_kind || "evm");
    if (Number(target.is_main) === 1) {
      throw new Error("该地址已是主地址");
    }
    if (String(target.status || "") !== "grace") {
      throw new Error("仅「过渡」地址可设为主，已停用不可复活");
    }
    const active = this.getMainWallet(kind);
    if (!active) throw new Error("暂无主地址");
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE custody_wallets
       SET is_main=0, is_active=0, status='grace', retired_at=?,
           gateway_bound=0, gateway_bound_at=NULL
       WHERE id=?`,
      [now, active.id]
    );
    this.db.run(
      `UPDATE custody_wallets
       SET is_main=1, is_active=1, status='active', retired_at=NULL,
           gateway_bound=0, gateway_bound_at=NULL
       WHERE id=?`,
      [target.id]
    );
    this._enforceGraceCap(kind);
    this.persist();
    return {
      ...this.walletSlotSummary(kind),
      old_id: active.id,
      old_address: active.address,
      new_id: target.id,
      new_address: target.address,
      need_rebind_gateway: true,
    };
  }

  setGatewayBound(walletKind, bound) {
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE custody_wallets SET gateway_bound=?, gateway_bound_at=?
       WHERE user_id=1 AND wallet_kind=? AND is_main=1`,
      [bound ? 1 : 0, bound ? now : null, walletKind]
    );
    this.persist();
  }

  /**
   * Soft-delete a grace (transition) wallet → retired.
   * Main address cannot be deleted.
   */
  retireWalletSlot(walletId) {
    const target = this.getWalletById(walletId);
    if (!target) throw new Error("地址不存在");
    if (Number(target.is_main) === 1) {
      throw new Error("主地址不可删除，请先将其他过渡地址「设为主」");
    }
    if (String(target.status || "") === "retired") {
      throw new Error("该地址已停用");
    }
    if (String(target.status || "") !== "grace") {
      throw new Error("仅「过渡」地址可删除");
    }
    const kind = String(target.wallet_kind || "evm");
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE custody_wallets
       SET is_main=0, is_active=0, status='retired', retired_at=?,
           gateway_bound=0, gateway_bound_at=NULL
       WHERE id=? AND user_id=1`,
      [now, target.id]
    );
    this.persist();
    return {
      ...this.walletSlotSummary(kind),
      retired_id: target.id,
      retired_address: target.address,
      wallet_kind: kind,
    };
  }

  /**
   * Persist DEX balances for the main wallet of a kind.
   * @param {string} walletKind
   * @param {{ nativeCol: string, stableCol: string, native: string, stable: string }} vals
   */
  updateDexBalances(walletKind, vals) {
    const now = new Date().toISOString();
    const nativeCol = String(vals.nativeCol || "");
    const stableCol = String(vals.stableCol || "");
    const allowed = new Set([
      "bnb_balance",
      "usdt_balance",
      "eth_balance",
      "eth_usdt_balance",
      "base_balance",
      "base_usdc_balance",
      "sol_balance",
      "sol_usdc_balance",
    ]);
    if (!allowed.has(nativeCol) || !allowed.has(stableCol)) {
      throw new Error("无效余额列");
    }
    this.db.run(
      `UPDATE custody_wallets SET ${nativeCol}=?, ${stableCol}=?, balances_updated_at=?
       WHERE user_id=1 AND wallet_kind=? AND is_main=1`,
      [String(vals.native ?? "0"), String(vals.stable ?? "0"), now, walletKind]
    );
    this.persist();
    return this.getMainWallet(walletKind);
  }
}

module.exports = { LocalDb };
