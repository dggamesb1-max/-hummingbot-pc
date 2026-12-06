"use strict";

const {
  getPaperState,
  setPaperState,
  applySimSwap,
  gridPrices,
  defaultMid,
  runGridSimRound,
} = require("../paper");
const { getTemplate, listTemplates } = require("./templates");
const {
  executeCexMarket,
  executeCexLimit,
  cancelCexOrder,
  listCexOpenOrders,
  executeDexSwap,
  quoteDex,
  cexSymbol,
} = require("./executor");
const {
  venueFeeBps,
  resolveFeeBps,
  defaultFeeTier,
  assessGridFees,
  extractCexFeeQuote,
  estimateFeeQuote,
} = require("./fees");
const path = require("path");
const fs = require("fs");
const { backtestGrid, fetchBinanceKlines } = require("./backtest");
const {
  BinanceFillStream,
  parseBinanceExecutionReport,
} = require("./userStream");

const STORE_KEY = "strategy_instances";

function uid() {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Strategy framework: paper + live (CEX/DEX) ticks with risk gates.
 */
class StrategyEngine {
  /**
   * @param {{
   *   db: import('../db').LocalDb,
   *   getVenueId: () => string,
   *   getVenue: (id: string) => any,
   *   addTrade: (row: object) => void,
   *   getCexClient?: (venue: any) => Promise<any>,
   *   getBinanceClient?: () => Promise<any>,
   *   getGateway?: () => any,
   *   getDexWallet?: (venue: any) => any,
   *   intervalMs?: number,
   *   liveIntervalMs?: number,
   * }} opts
   */
  constructor(opts) {
    this.db = opts.db;
    this.getVenueId = opts.getVenueId;
    this.getVenue = opts.getVenue;
    this.addTrade = opts.addTrade;
    this.getCexClient = opts.getCexClient;
    this.getBinanceClient = opts.getBinanceClient;
    this.getGateway = opts.getGateway;
    this.getDexWallet = opts.getDexWallet;
    this.intervalMs = opts.intervalMs || 5000;
    this.liveIntervalMs = opts.liveIntervalMs || 30000;
    /** Faster cadence when resting limit orders need fill checks / WS fallback. */
    this.fillIntervalMs = opts.fillIntervalMs || 5000;
    this.linkCheckMs = opts.linkCheckMs || 15000;
    /** @type {ReturnType<typeof setInterval>|null} */
    this._timer = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this._tgPollTimer = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this._linkTimer = null;
    /** @type {Map<string, BinanceFillStream>} */
    this._fillFeeds = new Map();
    this._fillFeedStatus = { ok: false, detail: "未启动", at: "" };
    this._tgOffset = 0;
    try {
      this._tgOffset = Number(this.db.getState("telegram_update_offset") || 0) || 0;
    } catch {
      this._tgOffset = 0;
    }
  }

  list() {
    return this._load().sort((a, b) =>
      String(b.updatedAt).localeCompare(String(a.updatedAt))
    );
  }

  templates() {
    return listTemplates();
  }

  /** Effective fee bps (user tier overrides venue default). */
  feeBps(kind = "taker", venueId) {
    const venue = this.getVenue(venueId || this.getVenueId());
    return resolveFeeBps(this.db, venue, kind);
  }

  getFeeTiers() {
    try {
      const raw = this.db.getState("fee_tier") || "";
      if (!raw) return defaultFeeTier();
      return { ...defaultFeeTier(), ...JSON.parse(raw) };
    } catch {
      return defaultFeeTier();
    }
  }

  setFeeTiers(cfg = {}) {
    const next = {
      makerBps: Number(cfg.makerBps != null ? cfg.makerBps : 10),
      takerBps: Number(cfg.takerBps != null ? cfg.takerBps : 10),
      limitAs: String(cfg.limitAs || "maker").toLowerCase() === "taker"
        ? "taker"
        : "maker",
    };
    this.db.setState("fee_tier", JSON.stringify(next));
    return next;
  }

  /** Fee-aware grid spacing check for current/default venue. */
  assessGrid(params, venueId) {
    const venue = this.getVenue(venueId || this.getVenueId());
    const orderType = String((params && params.orderType) || "limit").toLowerCase();
    return assessGridFees({
      lower: params && params.lower,
      upper: params && params.upper,
      grids: params && params.grids,
      feeBps: this.feeBps(orderType === "market" ? "market" : "limit", venueId),
    });
  }

  get(id) {
    return this._load().find((x) => x.id === id) || null;
  }

  create({ templateId, name, params, risk, mode, liveAck }) {
    const tpl = getTemplate(templateId);
    if (!tpl) throw new Error("未知策略模板");
    const venue = this.getVenue(this.getVenueId());
    const p = { ...tpl.defaultParams, ...(params || {}) };
    if (!p.base) p.base = venue.default_base;
    if (!p.quote) p.quote = venue.default_quote;
    // DEX prefer USDC for Uniswap pools when user left default USDT on eth
    if (
      venue.venue_kind === "dex" &&
      venue.connector === "uniswap" &&
      String(p.quote).toUpperCase() === "USDT"
    ) {
      p.quote = venue.default_quote === "USDC" ? "USDC" : p.quote;
      if (venue.id === "eth_uniswap") p.quote = "USDC";
    }
    this._validateParams(tpl.id, p);

    const wantLive = mode === "live";
    if (wantLive && !liveAck) {
      throw new Error("创建实盘策略前请确认风险勾选（可能亏损本金）");
    }

    const inst = {
      id: uid(),
      templateId: tpl.id,
      name: String(name || tpl.name).slice(0, 40),
      venueId: venue.id,
      mode: wantLive ? "live" : "paper",
      status: "stopped",
      params: p,
      risk: { ...tpl.defaultRisk, ...(risk || {}) },
      runtime: this._freshRuntime(),
      liveAck: Boolean(liveAck),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const all = this._load();
    all.push(inst);
    this._save(all);
    return inst;
  }

  update(id, patch) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    const cur = all[i];
    if (cur.status === "running") throw new Error("请先停止策略再改参数");
    if (patch.name != null) cur.name = String(patch.name).slice(0, 40);
    if (patch.params) {
      cur.params = { ...cur.params, ...patch.params };
      this._validateParams(cur.templateId, cur.params);
    }
    if (patch.risk) cur.risk = { ...cur.risk, ...patch.risk };
    cur.updatedAt = new Date().toISOString();
    all[i] = cur;
    this._save(all);
    return cur;
  }

  remove(id) {
    const all = this._load().filter((x) => x.id !== id);
    this._save(all);
    return { ok: true };
  }

  async start(id, opts = {}) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    const inst = all[i];
    this._validateParams(inst.templateId, inst.params);

    const flight = await this.preflight(id, { mid: opts.mid });
    if (flight.hardFail) {
      const first = flight.checks.find((c) => c.level === "fail");
      throw new Error(
        `启动前检查未通过：${(first && first.msg) || "请检查参数/场所"}`
      );
    }
    if (inst.mode === "live" && flight.hasWarn && !opts.acceptWarn) {
      const warns = flight.checks
        .filter((c) => c.level === "warn")
        .map((c) => c.msg)
        .join("；");
      throw new Error(`启动前有警告，请确认后重试：${warns}`);
    }
    if (inst.mode !== "paper" && inst.mode !== "live") {
      throw new Error("未知运行模式");
    }

    const prev = inst.runtime || this._freshRuntime();
    inst.status = "running";
    inst.runtime = {
      ...this._freshRuntime(),
      ...prev,
      startedAt: prev.startedAt || new Date().toISOString(),
      sessionStartedAt: new Date().toISOString(),
      lastError: "",
      dayKey: prev.dayKey || dayKey(),
      consecFails: 0,
      consecRejects: 0,
      consecReconcileFails: 0,
    };
    inst.updatedAt = new Date().toISOString();
    all[i] = inst;
    this._save(all);
    // Reconcile resting limits with exchange after restart / re-start
    if (
      inst.mode === "live" &&
      inst.templateId === "grid" &&
      this._orderType(inst) === "limit"
    ) {
      try {
        await this.reconcileOpenOrders(inst.id);
      } catch (e) {
        this._pushAlert(
          inst,
          "warn",
          `挂单对账未完成：${e.message || e}`
        );
      }
    }
    this.ensureTimer();
    this.ensureTelegramPoller();
    this.ensureLinkWatcher();
    this.ensureFillFeeds().catch(() => {});
    return inst;
  }

  async stop(id) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    await this._cancelOpenOrders(all[i]).catch(() => {});
    all[i].status = "stopped";
    if (all[i].runtime) all[i].runtime.offlinePaused = false;
    all[i].updatedAt = new Date().toISOString();
    this._save(all);
    if (!all.some((x) => x.status === "running")) {
      this.stopTimer();
      this.stopLinkWatcher();
      this.stopFillFeeds();
    }
    return all[i];
  }

  /** Stop every running/paused strategy. Returns count stopped. */
  async stopAll() {
    const all = this._load();
    let n = 0;
    const now = new Date().toISOString();
    for (const inst of all) {
      if (inst.status === "running" || inst.status === "paused") {
        await this._cancelOpenOrders(inst).catch(() => {});
        inst.status = "stopped";
        inst.updatedAt = now;
        n += 1;
      }
    }
    if (n) this._save(all);
    this.stopTimer();
    return { stopped: n, strategies: all };
  }

  exportFillsCsv(id) {
    const fills = this.getFills(id, 200);
    const inst = this.get(id);
    const header = [
      "ts",
      "strategy",
      "side",
      "price",
      "amount",
      "quoteFlow",
      "feeQuote",
      "realizedDelta",
      "orderId",
    ];
    const lines = [header.join(",")];
    for (const f of fills) {
      lines.push(
        [
          f.ts || "",
          JSON.stringify(String((inst && inst.name) || id)),
          f.side || "",
          f.price,
          f.amount,
          f.quoteFlow,
          f.feeQuote,
          f.realizedDelta,
          JSON.stringify(String(f.orderId || "")),
        ].join(",")
      );
    }
    return {
      filename: `strategy-fills-${id}.csv`,
      csv: lines.join("\n"),
      count: fills.length,
    };
  }

  async runBacktest(params = {}) {
    const venue = this.getVenue(params.venueId || this.getVenueId());
    const base = params.base || venue.default_base;
    const quote = params.quote || venue.default_quote;
    const feeBps =
      params.feeBps != null
        ? Number(params.feeBps)
        : this.feeBps(
            String(params.orderType || "limit").toLowerCase() === "market"
              ? "market"
              : "limit"
          );
    const interval = params.interval || "1h";
    const limit = params.limit || 168;
    const candles =
      params.candles ||
      (await fetchBinanceKlines({
        base,
        quote,
        interval,
        limit,
      }));
    const result = backtestGrid({
      lower: params.lower,
      upper: params.upper,
      grids: params.grids,
      amountPerGrid: params.amountPerGrid,
      feeBps,
      candles,
    });
    const snapshot = {
      ...result,
      base,
      quote,
      feeBps,
      interval,
      limit,
      lower: Number(params.lower),
      upper: Number(params.upper),
      grids: Number(params.grids),
      amountPerGrid: Number(params.amountPerGrid),
      ts: new Date().toISOString(),
    };
    try {
      this.db.setState("last_backtest", JSON.stringify(snapshot));
    } catch {
      /* ignore */
    }
    return snapshot;
  }

  async pause(id) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    if (all[i].status !== "running") throw new Error("仅运行中的策略可暂停");
    await this._cancelOpenOrders(all[i]).catch(() => {});
    all[i].status = "paused";
    all[i].updatedAt = new Date().toISOString();
    this._save(all);
    if (!all.some((x) => x.status === "running")) this.stopTimer();
    return all[i];
  }

  async resume(id) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    if (all[i].status !== "paused") throw new Error("仅暂停中的策略可继续");
    // reuse start checks without wiping pnl; warnings already accepted when first started
    return this.start(id, { acceptWarn: true });
  }

  copy(id, name) {
    const src = this.get(id);
    if (!src) throw new Error("策略不存在");
    return this.create({
      templateId: src.templateId,
      name: String(name || `${src.name}-副本`).slice(0, 40),
      params: { ...src.params },
      risk: { ...src.risk },
      mode: src.mode,
      liveAck: src.mode === "live" ? Boolean(src.liveAck) : false,
    });
  }

  /**
   * Same params → new live instance (optional size scale for small live).
   * Does not start automatically.
   */
  promoteToLive(id, { liveAck, scale, name } = {}) {
    const src = this.get(id);
    if (!src) throw new Error("策略不存在");
    if (!liveAck) throw new Error("创建实盘前请确认风险勾选");
    const params = { ...src.params };
    const s = Number(scale);
    if (Number.isFinite(s) && s > 0 && s < 1) {
      if (src.templateId === "grid" && params.amountPerGrid != null) {
        params.amountPerGrid = Number(params.amountPerGrid) * s;
      }
      if (src.templateId === "dca" && params.amountStable != null) {
        params.amountStable = Number(params.amountStable) * s;
      }
    }
    return this.create({
      templateId: src.templateId,
      name: String(name || `${src.name}-实盘`).slice(0, 40),
      params,
      risk: { ...src.risk },
      mode: "live",
      liveAck: true,
    });
  }

  /**
   * Recenters grid lower/upper around mid, keeping the same width.
   */
  regridAroundMid(id, midPrice) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    const cur = all[i];
    if (cur.templateId !== "grid") throw new Error("仅网格策略可重铺区间");
    if (cur.status === "running") throw new Error("请先停止策略再重铺区间");
    const lo = Number(cur.params.lower);
    const hi = Number(cur.params.upper);
    if (!(hi > lo)) throw new Error("当前区间无效");
    const mid =
      Number(midPrice) ||
      Number(cur.runtime && cur.runtime.lastMid) ||
      0;
    if (!(mid > 0)) throw new Error("需要有效中间价（填写参考价或等行情）");
    const half = (hi - lo) / 2;
    cur.params = {
      ...cur.params,
      lower: mid - half,
      upper: mid + half,
    };
    this._validateParams("grid", cur.params);
    cur.updatedAt = new Date().toISOString();
    all[i] = cur;
    this._save(all);
    return cur;
  }

  /**
   * Pre-start checklist. hardFail items must be fixed; warn can continue with confirm.
   */
  async preflight(id, opts = {}) {
    const inst = this.get(id);
    if (!inst) throw new Error("策略不存在");
    const checks = [];
    const push = (key, ok, msg, level = ok ? "ok" : "fail") => {
      checks.push({ key, ok, msg, level });
    };

    push("params", true, "参数已加载", "ok");
    try {
      this._validateParams(inst.templateId, inst.params);
      push("validate", true, "参数校验通过", "ok");
    } catch (e) {
      push("validate", false, String(e.message || e), "fail");
    }

    if (inst.mode === "paper") {
      const paper = getPaperState(this.db);
      if (!paper.enabled) {
        push("paper", false, "模拟盘未启用（开发者面板开启）", "fail");
      } else {
        push(
          "paper",
          true,
          `模拟盘余额 native=${paper.native} stable=${paper.stable}`,
          "ok"
        );
      }
    } else {
      if (!inst.liveAck) {
        push("liveAck", false, "实盘风险未确认", "fail");
      } else {
        push("liveAck", true, "实盘风险已确认", "ok");
      }
      try {
        await this._assertLiveReady(inst);
        push("venue", true, "场所/API/Gateway 就绪", "ok");
      } catch (e) {
        push("venue", false, String(e.message || e), "fail");
      }
    }

    if (inst.templateId === "grid") {
      const fee = this.assessGrid(inst.params, inst.venueId);
      if (fee.level === "bad") {
        push(
          "gridFee",
          false,
          `格距 ${fee.spacingPct.toFixed(3)}% < 盈亏平衡 ${fee.breakEvenPct.toFixed(3)}%`,
          "fail"
        );
      } else if (fee.level === "warn") {
        push(
          "gridFee",
          true,
          `格距偏紧 ${fee.spacingPct.toFixed(3)}%（平衡 ${fee.breakEvenPct.toFixed(3)}%）`,
          "warn"
        );
      } else {
        push(
          "gridFee",
          true,
          `格距费后可跑 ${fee.spacingPct.toFixed(3)}%`,
          "ok"
        );
      }

      let mid = Number(opts.mid) || Number(inst.runtime && inst.runtime.lastMid) || 0;
      if (!(mid > 0)) {
        try {
          mid = await this._resolveMid(inst, { mid: opts.mid, force: true });
        } catch (e) {
          push("mid", false, `无法取得中间价：${e.message || e}`, "warn");
          mid = 0;
        }
      }
      if (mid > 0) {
        const lo = Number(inst.params.lower);
        const hi = Number(inst.params.upper);
        if (mid < lo || mid > hi) {
          push(
            "range",
            false,
            `中间价 ${mid.toFixed(4)} 已在区间外 [${lo}, ${hi}]`,
            "fail"
          );
        } else {
          push("range", true, `中间价 ${mid.toFixed(4)} 在区间内`, "ok");
        }
      }
    }

    const hardFail = checks.some((c) => c.level === "fail");
    const hasWarn = checks.some((c) => c.level === "warn");
    return {
      ok: !hardFail,
      hardFail,
      hasWarn,
      checks,
      strategy: this.enrichWithPnl(inst),
    };
  }

  /**
   * Market-sell fraction of strategy base position (stop strategy first).
   * Live: prefer exchange free base balance, then sync local basePos.
   * fraction: 0.5 = half, 1 = flatten all.
   */
  async flatten(id, { fraction = 1, mid } = {}) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    const inst = all[i];
    if (inst.status === "running") {
      throw new Error("请先停止策略再减仓/平仓");
    }
    const frac = Number(fraction);
    if (!(frac > 0) || frac > 1) throw new Error("减仓比例须在 (0,1]");
    inst.runtime = inst.runtime || this._freshRuntime();
    let basePos = Number(inst.runtime.basePos) || 0;
    let exchangeFree = null;
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const p = inst.params || {};
    if (
      inst.mode === "live" &&
      venue &&
      venue.venue_kind === "cex" &&
      p.base
    ) {
      try {
        exchangeFree = await this._cexFreeBalance(venue, p.base);
        if (Number.isFinite(exchangeFree) && exchangeFree >= 0) {
          // Sellable = free on exchange; sync local book to that truth.
          basePos = exchangeFree;
          inst.runtime.basePos = exchangeFree;
          inst.runtime.lastExchangeBaseFree = exchangeFree;
          inst.runtime.lastExchangeSyncAt = new Date().toISOString();
        }
      } catch (e) {
        this._pushAlert(
          inst,
          "warn",
          `平仓前交易所余额查询失败，改用本地仓位：${e.message || e}`
        );
      }
    }
    if (!(basePos > 1e-12)) throw new Error("当前无基础币仓位可平（本地与交易所可用均为0）");
    const amountBase = basePos * frac;
    const px =
      Number(mid) ||
      Number(inst.runtime && inst.runtime.lastMid) ||
      (await this._resolveMid(inst, { mid, force: true }));
    if (!(px > 0)) throw new Error("需要有效中间价才能平仓");
    const placed = await this._place(inst, {
      side: "SELL",
      amountBase,
      price: px,
    });
    inst.runtime.lastError =
      frac >= 0.999
        ? exchangeFree != null
          ? `已市价平仓（按交易所可用 ${exchangeFree}）`
          : "已市价平仓（卖出全部基础仓）"
        : `已市价减仓 ${(frac * 100).toFixed(0)}%`;
    inst.updatedAt = new Date().toISOString();
    all[i] = inst;
    this._save(all);
    return {
      ok: true,
      fill: placed.fill,
      exchangeFree,
      strategy: this.enrichWithPnl(inst),
    };
  }

  async tick(id, opts = {}) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    let inst = all[i];
    try {
      const result = await this._tickOne(inst, opts);
      inst = result.inst;
      const rtOk = inst.runtime || this._freshRuntime();
      rtOk.ticksOk = Number(rtOk.ticksOk || 0) + 1;
      const dayOk = this._ensureDayLedger(rtOk);
      dayOk.ticksOk = Number(dayOk.ticksOk || 0) + 1;
      if (result.fills && result.fills.length) {
        dayOk.fills = Number(dayOk.fills || 0) + result.fills.length;
        let feeSum = 0;
        for (const f of result.fills) feeSum += Number(f.feeQuote || 0);
        dayOk.fees = Number(dayOk.fees || 0) + feeSum;
      }
      dayOk.cashHint = Number(inst.runtime && inst.runtime.realizedPnl) || 0;
      inst.runtime = rtOk;
      all[i] = inst;
      this._save(all);
      if (
        result.breakout ||
        inst.status === "stopped" ||
        inst.status === "error" ||
        inst.status === "paused"
      ) {
        if (!all.some((x) => x.status === "running")) this.stopTimer();
      }
      return result;
    } catch (e) {
      inst.runtime = {
        ...(inst.runtime || {}),
        lastError: String(e.message || e),
        lastTickAt: new Date().toISOString(),
      };
      const fails = Number(inst.runtime.consecFails || 0) + 1;
      inst.runtime.consecFails = fails;
      inst.runtime.ticksFail = Number(inst.runtime.ticksFail || 0) + 1;
      const dayFail = this._ensureDayLedger(inst.runtime);
      dayFail.ticksFail = Number(dayFail.ticksFail || 0) + 1;
      if (!opts.fromTimer || fails >= 5) {
        inst.status = "error";
      }
      this._maybeHeal(inst, "tick");
      inst.updatedAt = new Date().toISOString();
      all[i] = inst;
      this._save(all);
      throw e;
    }
  }

  async tickAll() {
    const running = this._load().filter((x) => x.status === "running");
    const out = [];
    for (const inst of running) {
      try {
        // live: full tick ~30s; with resting orders use faster fill cadence (~5s)
        if (inst.mode === "live" && inst.runtime && inst.runtime.lastTickAt) {
          const elapsed =
            Date.now() - Date.parse(inst.runtime.lastTickAt || 0);
          const openN = ((inst.runtime && inst.runtime.openOrders) || []).length;
          const needFast =
            openN > 0 ||
            this._orderType(inst) === "limit" ||
            !this._fillFeedStatus.ok;
          const minGap = needFast ? this.fillIntervalMs : this.liveIntervalMs;
          if (elapsed >= 0 && elapsed < minGap - 500) {
            out.push({
              ok: true,
              id: inst.id,
              skipped: true,
              reason: needFast ? "fills-interval" : "live-interval",
            });
            continue;
          }
        }
        const result = await this.tick(inst.id, { fromTimer: true });
        this._noteLink(inst.id, true);
        out.push(result);
      } catch (e) {
        const msg = String(e.message || e);
        if (this._isNetworkError(msg)) {
          this._noteLink(inst.id, false, msg);
        }
        out.push({ ok: false, id: inst.id, error: msg });
      }
    }
    return out;
  }

  ensureTimer() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.tickAll().catch(() => {});
    }, this.intervalMs);
    if (this._timer.unref) this._timer.unref();
    this.ensureLinkWatcher();
    this.ensureFillFeeds().catch(() => {});
  }

  stopTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    // Keep link watcher alive while any strategy is offline-paused (for auto-resume).
    const needLink = this._load().some(
      (x) => x.runtime && x.runtime.offlinePaused && x.status === "paused"
    );
    if (needLink) {
      this.ensureLinkWatcher();
      this.stopFillFeeds();
    } else {
      this.stopLinkWatcher();
      this.stopFillFeeds();
    }
  }

  ensureLinkWatcher() {
    if (this._linkTimer) return;
    this._linkTimer = setInterval(() => {
      this._linkWatchTick().catch(() => {});
    }, this.linkCheckMs);
    if (this._linkTimer.unref) this._linkTimer.unref();
  }

  stopLinkWatcher() {
    if (this._linkTimer) {
      clearInterval(this._linkTimer);
      this._linkTimer = null;
    }
  }

  _isNetworkError(msg) {
    return /network|econn|etimedout|timeout|fetch failed|enotfound|eai_again|socket|503|502|504|offline|aborted|unreachable/i.test(
      String(msg || "")
    );
  }

  _noteLink(id, ok, detail) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) return;
    const inst = all[i];
    const rt = inst.runtime || this._freshRuntime();
    rt.linkOk = Boolean(ok);
    rt.lastLinkAt = new Date().toISOString();
    if (ok) {
      rt.consecOffline = 0;
      if (detail) rt.lastLinkDetail = String(detail).slice(0, 160);
    } else {
      rt.consecOffline = Number(rt.consecOffline || 0) + 1;
      rt.lastLinkDetail = String(detail || "offline").slice(0, 160);
      if (inst.status === "running" && rt.consecOffline >= 3) {
        rt.offlinePaused = true;
        rt.lastError = `网络离线自愈暂停：${rt.lastLinkDetail}`;
        inst.status = "paused";
        inst.updatedAt = new Date().toISOString();
        this._pushAlert(inst, "breakout", rt.lastError);
      }
    }
    inst.runtime = rt;
    all[i] = inst;
    this._save(all);
    if (ok === false && !all.some((x) => x.status === "running")) {
      this.stopTimer();
    }
  }

  async _linkWatchTick() {
    const all = this._load();
    const live = all.filter(
      (x) =>
        x.mode === "live" &&
        (x.status === "running" ||
          (x.status === "paused" && x.runtime && x.runtime.offlinePaused))
    );
    for (const inst of live) {
      const venue = this.getVenue(inst.venueId || this.getVenueId());
      if (!venue || venue.venue_kind !== "cex") continue;
      let ok = false;
      let detail = "";
      try {
        const client = await this._cexClient(venue);
        ok = Boolean(await client.ping());
        if (!ok) detail = "ping 失败";
      } catch (e) {
        ok = false;
        detail = String(e.message || e);
      }
      if (ok) {
        const wasOffline = inst.runtime && inst.runtime.offlinePaused;
        this._noteLink(inst.id, true, "link ok");
        if (wasOffline) {
          await this._resumeAfterOffline(inst.id);
        }
      } else if (inst.status === "running") {
        this._noteLink(inst.id, false, detail || "ping fail");
      }
    }
    this.ensureFillFeeds().catch(() => {});
  }

  async _resumeAfterOffline(id) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) return;
    const inst = all[i];
    if (!(inst.runtime && inst.runtime.offlinePaused)) return;
    if (inst.status !== "paused") return;
    inst.status = "running";
    inst.runtime.offlinePaused = false;
    inst.runtime.consecOffline = 0;
    inst.runtime.consecFails = 0;
    inst.runtime.lastError = "网络恢复，已自动继续";
    inst.updatedAt = new Date().toISOString();
    all[i] = inst;
    this._save(all);
    this._pushAlert(inst, "info", "网络恢复：策略已自动继续并准备对账");
    this.ensureTimer();
    try {
      if (
        inst.templateId === "grid" &&
        this._orderType(inst) === "limit"
      ) {
        await this.reconcileOpenOrders(inst.id);
      }
    } catch (e) {
      this._pushAlert(
        inst,
        "warn",
        `恢复后对账失败：${e.message || e}`
      );
    }
  }

  async ensureFillFeeds() {
    const liveBinance = this._load().filter((x) => {
      if (x.mode !== "live" || x.status !== "running") return false;
      const v = this.getVenue(x.venueId || this.getVenueId());
      return (
        v &&
        v.venue_kind === "cex" &&
        String(v.connector || "").toLowerCase() === "binance"
      );
    });
    if (!liveBinance.length) {
      this.stopFillFeeds();
      this._fillFeedStatus = {
        ok: false,
        detail: "无运行中的 Binance 实盘（OKX 用 REST 快轮询）",
        at: new Date().toISOString(),
      };
      return;
    }
    const key = "binance";
    if (this._fillFeeds.has(key)) return;
    try {
      const venue = this.getVenue(
        liveBinance[0].venueId || this.getVenueId()
      );
      const client = await this._cexClient(venue);
      if (!client.createListenKey) {
        this._fillFeedStatus = {
          ok: false,
          detail: "客户端不支持 listenKey",
          at: new Date().toISOString(),
        };
        return;
      }
      const feed = new BinanceFillStream({
        client,
        onEvent: (ev) => this._onFillStreamEvent(ev),
        onStatus: (s) => {
          this._fillFeedStatus = {
            ok: Boolean(s.ok),
            detail: String(s.detail || ""),
            at: new Date().toISOString(),
          };
        },
      });
      const started = await feed.start();
      if (started) this._fillFeeds.set(key, feed);
    } catch (e) {
      this._fillFeedStatus = {
        ok: false,
        detail: String(e.message || e),
        at: new Date().toISOString(),
      };
    }
  }

  stopFillFeeds() {
    for (const feed of this._fillFeeds.values()) {
      try {
        feed.stop();
      } catch {
        /* ignore */
      }
    }
    this._fillFeeds.clear();
  }

  _onFillStreamEvent(ev) {
    const parsed = parseBinanceExecutionReport(ev);
    if (!parsed || !(parsed.lastQty > 0)) return;
    const all = this._load();
    let changed = false;
    for (const inst of all) {
      if (inst.mode !== "live" || inst.status !== "running") continue;
      const opens = (inst.runtime && inst.runtime.openOrders) || [];
      const idx = opens.findIndex(
        (o) => String(o.orderId) === String(parsed.orderId)
      );
      if (idx < 0) continue;
      const o = opens[idx];
      const prevFilled = Number(o.filledQty || 0);
      const cum = Number(parsed.cumQty || prevFilled + parsed.lastQty);
      const delta = Math.max(0, cum - prevFilled);
      if (!(delta > 0)) continue;
      const px = Number(parsed.price) || Number(o.price) || 0;
      const quoteFlow = delta * px;
      this._applyFillToPos(inst, {
        side: parsed.side || o.side,
        amount: delta,
        price: px,
        quoteFlow,
        feeQuote: estimateFeeQuote(
          quoteFlow,
          this.feeBps("limit", inst.venueId)
        ),
        orderId: parsed.orderId,
      });
      o.filledQty = cum;
      o.status = parsed.status || o.status;
      if (
        String(parsed.status).toUpperCase() === "FILLED" ||
        cum + 1e-12 >= Number(o.origQty || o.amount || 0)
      ) {
        opens.splice(idx, 1);
      } else {
        opens[idx] = o;
      }
      inst.runtime.openOrders = opens;
      inst.runtime.lastFillAt = new Date().toISOString();
      inst.updatedAt = new Date().toISOString();
      changed = true;
      this._pushAlert(
        inst,
        "info",
        `成交推送：${parsed.side} ${delta} @ ${px}`
      );
      break;
    }
    if (changed) this._save(all);
  }

  ensureTelegramPoller() {
    const cfg = this.getTelegramConfig();
    if (!cfg.enabled || !cfg.botToken || !cfg.chatId) {
      this.stopTelegramPoller();
      return;
    }
    if (this._tgPollTimer) return;
    this._tgPollTimer = setInterval(() => {
      this._pollTelegramCommands().catch(() => {});
    }, 4000);
    if (this._tgPollTimer.unref) this._tgPollTimer.unref();
  }

  stopTelegramPoller() {
    if (this._tgPollTimer) {
      clearInterval(this._tgPollTimer);
      this._tgPollTimer = null;
    }
  }

  dispose() {
    this.stopTimer();
    this.stopTelegramPoller();
    this.stopLinkWatcher();
    this.stopFillFeeds();
  }

  /**
   * Sync local openOrders with exchange after restart / reconnect.
   * - Keep intersection by orderId
   * - Adopt exchange orders that look like our grid levels
   * - Drop local ghosts that exchange no longer has
   */
  async reconcileOpenOrders(id) {
    const all = this._load();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("策略不存在");
    const inst = all[i];
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const p = inst.params || {};
    const rt = inst.runtime || this._freshRuntime();
    const local = Array.isArray(rt.openOrders) ? rt.openOrders.slice() : [];

    if (inst.mode !== "live" || venue.venue_kind !== "cex") {
      return {
        ok: true,
        local: local.length,
        exchange: 0,
        kept: local.length,
        adopted: 0,
        dropped: 0,
        openOrders: local,
      };
    }

    const client = await this._cexClient(venue);
    const rows = await listCexOpenOrders(
      client,
      { base: p.base, quote: p.quote },
      venue.connector
    );
    const levels = new Set(
      gridPrices(p.lower, p.upper, p.grids).map((x) => Number(x).toFixed(8))
    );
    const amount = Number(p.amountPerGrid);

    const exById = new Map();
    for (const r of rows) {
      const oid = String(r.orderId || r.ordId || "");
      if (!oid) continue;
      const side = String(r.side || "").toUpperCase();
      const price = Number(r.price || r.px || 0);
      const orig = Number(r.origQty || r.sz || r.amount || amount);
      const exec = Number(r.executedQty || r.accFillSz || 0);
      exById.set(oid, {
        side,
        price,
        amount: Math.max(0, orig - exec) || amount,
        origQty: orig || amount,
        filledQty: exec,
        orderId: oid,
        status: String(r.status || r.state || "NEW"),
      });
    }

    let kept = 0;
    let dropped = 0;
    let adopted = 0;
    const merged = [];
    const seen = new Set();

    for (const o of local) {
      const oid = String(o.orderId || "");
      if (!oid || oid.startsWith("PAPER-")) continue;
      if (exById.has(oid)) {
        const ex = exById.get(oid);
        merged.push({
          ...o,
          ...ex,
          price: ex.price || o.price,
          amount: ex.amount || o.amount,
          origQty: ex.origQty || o.origQty || o.amount,
          filledQty: ex.filledQty || 0,
        });
        seen.add(oid);
        kept += 1;
      } else {
        dropped += 1;
      }
    }

    for (const [oid, ex] of exById.entries()) {
      if (seen.has(oid)) continue;
      const pxKey = Number(ex.price).toFixed(8);
      // adopt if price matches a grid level (or near)
      let match = levels.has(pxKey);
      if (!match) {
        for (const lv of levels) {
          if (Math.abs(Number(lv) - Number(ex.price)) / Math.max(Number(ex.price), 1e-9) < 0.0005) {
            match = true;
            break;
          }
        }
      }
      if (!match) continue;
      if (ex.side !== "BUY" && ex.side !== "SELL") continue;
      merged.push(ex);
      seen.add(oid);
      adopted += 1;
    }

    rt.openOrders = merged;
    rt.lastReconcileAt = new Date().toISOString();
    rt.lastReconcile = {
      exchange: rows.length,
      localBefore: local.length,
      kept,
      adopted,
      dropped,
    };
    inst.runtime = rt;
    inst.updatedAt = new Date().toISOString();
    all[i] = inst;
    this._save(all);
    this._noteReconcile(inst, true);
    // persist heal counters after note
    const all2 = this._load();
    const j = all2.findIndex((x) => x.id === id);
    if (j >= 0) {
      all2[j].runtime = inst.runtime;
      this._save(all2);
    }
    this._pushAlert(
      inst,
      "info",
      `挂单对账：交易所${rows.length} · 保留${kept} · 收养${adopted} · 丢弃本地幽灵${dropped}`
    );
    return {
      ok: true,
      local: local.length,
      exchange: rows.length,
      kept,
      adopted,
      dropped,
      openOrders: merged,
    };
  }

  /** Reconcile all running live limit grids (e.g. app boot). */
  async reconcileAllRunning() {
    const running = this._load().filter(
      (s) =>
        s.status === "running" &&
        s.mode === "live" &&
        s.templateId === "grid" &&
        this._orderType(s) === "limit"
    );
    const out = [];
    for (const s of running) {
      try {
        out.push({ id: s.id, ...(await this.reconcileOpenOrders(s.id)) });
      } catch (e) {
        const live = this.get(s.id);
        if (live) this._noteReconcile(live, false, e.message || e);
        out.push({ id: s.id, ok: false, error: String(e.message || e) });
      }
    }
    return out;
  }

  /**
   * Small grid parameter scan around base params.
   */
  async scanBacktest(params = {}) {
    const venue = this.getVenue(params.venueId || this.getVenueId());
    const base = params.base || venue.default_base;
    const quote = params.quote || venue.default_quote;
    const feeBps =
      params.feeBps != null
        ? Number(params.feeBps)
        : this.feeBps(
            String(params.orderType || "limit").toLowerCase() === "market"
              ? "market"
              : "limit"
          );
    const interval = params.interval || "1h";
    const limit = params.limit || 168;
    const candles =
      params.candles ||
      (await fetchBinanceKlines({ base, quote, interval, limit }));

    const baseLower = Number(params.lower);
    const baseUpper = Number(params.upper);
    const baseGrids = Math.max(1, Math.floor(Number(params.grids) || 5));
    const amount = Number(params.amountPerGrid);
    const mid = (baseLower + baseUpper) / 2;
    const half = (baseUpper - baseLower) / 2;
    if (!(half > 0) || !(amount > 0)) throw new Error("扫描参数无效");

    const gridOpts = [
      Math.max(1, baseGrids - 2),
      Math.max(1, baseGrids - 1),
      baseGrids,
      baseGrids + 1,
      baseGrids + 2,
    ];
    const widthScales = [0.9, 1.0, 1.1];
    const uniqueGrids = [...new Set(gridOpts)];

    const results = [];
    for (const g of uniqueGrids) {
      for (const scale of widthScales) {
        const h = half * scale;
        const lower = mid - h;
        const upper = mid + h;
        try {
          const r = backtestGrid({
            lower,
            upper,
            grids: g,
            amountPerGrid: amount,
            feeBps,
            candles,
          });
          results.push({
            lower,
            upper,
            grids: g,
            amountPerGrid: amount,
            widthScale: scale,
            cashPnl: r.cashPnl,
            maxDrawdown: r.maxDrawdown,
            maxDrawdownPct: r.maxDrawdownPct,
            fills: r.fills,
            cycles: r.cycles,
            feesPaid: r.feesPaid,
            verdict: r.verdict,
            score:
              Number(r.cashPnl) -
              Number(r.maxDrawdown) * 0.35 -
              Number(r.feesPaid) * 0.1,
          });
        } catch {
          /* skip invalid combo */
        }
      }
    }

    results.sort((a, b) => b.score - a.score);
    const best = results[0] || null;
    const scan = {
      ts: new Date().toISOString(),
      base,
      quote,
      feeBps,
      interval,
      candles: candles.length,
      baseParams: {
        lower: baseLower,
        upper: baseUpper,
        grids: baseGrids,
        amountPerGrid: amount,
      },
      count: results.length,
      best,
      results: results.slice(0, 12),
      note: "小范围扫描：格数±2、宽度×0.9/1.0/1.1；按 现金−0.35×回撤−0.1×费 排序。",
    };
    try {
      this.db.setState("last_param_scan", JSON.stringify(scan));
    } catch {
      /* ignore */
    }
    return scan;
  }

  getLastParamScan() {
    try {
      const raw = this.db.getState("last_param_scan") || "";
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  /**
   * Runtime health for UI / Telegram /status.
   */
  async healthSnapshot() {
    const list = this.listWithPnl();
    const rows = [];
    for (const s of list) {
      const rt = s.runtime || {};
      const openLocal = Array.isArray(rt.openOrders) ? rt.openOrders.length : 0;
      let openExchange = null;
      let reconcile = rt.lastReconcile || null;
      if (
        s.status === "running" &&
        s.mode === "live" &&
        s.templateId === "grid" &&
        this._orderType(s) === "limit"
      ) {
        try {
          const venue = this.getVenue(s.venueId || this.getVenueId());
          if (venue.venue_kind === "cex") {
            const client = await this._cexClient(venue);
            const ex = await listCexOpenOrders(
              client,
              { base: s.params.base, quote: s.params.quote },
              venue.connector
            );
            openExchange = ex.length;
          }
        } catch {
          openExchange = -1;
        }
      }
      const mismatch =
        openExchange != null &&
        openExchange >= 0 &&
        openLocal !== openExchange;
      rows.push({
        id: s.id,
        name: s.name,
        mode: s.mode,
        status: s.status,
        templateId: s.templateId,
        orderType: this._orderType(s),
        openLocal,
        openExchange,
        mismatch,
        fills: rt.fills || 0,
        lastFillAt: rt.lastFillAt || "",
        lastTickAt: rt.lastTickAt || "",
        lastError: rt.lastError || "",
        consecFails: rt.consecFails || 0,
        rejectCount: rt.rejectCount || 0,
        consecRejects: rt.consecRejects || 0,
        reconcileOkCount: rt.reconcileOkCount || 0,
        reconcileFailCount: rt.reconcileFailCount || 0,
        ticksOk: rt.ticksOk || 0,
        ticksFail: rt.ticksFail || 0,
        healPauseCount: rt.healPauseCount || 0,
        idleHours: this._idleHours(rt),
        linkOk: rt.linkOk !== false,
        consecOffline: rt.consecOffline || 0,
        offlinePaused: Boolean(rt.offlinePaused),
        lastLinkAt: rt.lastLinkAt || "",
        lastLinkDetail: rt.lastLinkDetail || "",
        health: s.health || null,
        dayNet: s.pnl && s.pnl.dayNet,
        cashPnl: s.pnl && s.pnl.cashPnl,
        lastReconcileAt: rt.lastReconcileAt || "",
        reconcile,
        dayLedger: (rt.dayLedger || []).slice(-7),
      });
    }
    return {
      ts: new Date().toISOString(),
      running: rows.filter((r) => r.status === "running").length,
      strategies: rows,
      durability: this.durabilitySnapshot(),
      feeTiers: this.getFeeTiers(),
      fillFeed: this._fillFeedStatus || { ok: false, detail: "" },
      alerts: this.listAlerts(5),
    };
  }

  /**
   * One-click ops pack: params, fills, health, durability, backtest/scan into a folder.
   */
  async exportOpsPack(targetDir) {
    if (!targetDir) throw new Error("需要导出目录");
    fs.mkdirSync(targetDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dir = path.join(targetDir, `hb-ops-${stamp}`);
    fs.mkdirSync(dir, { recursive: true });

    const strategies = this.listWithPnl();
    const health = await this.healthSnapshot();
    const durability = this.durabilitySnapshot();
    const meta = {
      exportedAt: new Date().toISOString(),
      feeTiers: this.getFeeTiers(),
      lastBacktest: this.getLastBacktest(),
      lastParamScan: this.getLastParamScan(),
      health,
      durability,
      strategies: strategies.map((s) => ({
        id: s.id,
        name: s.name,
        mode: s.mode,
        status: s.status,
        templateId: s.templateId,
        venueId: s.venueId,
        params: s.params,
        risk: s.risk,
        pnl: s.pnl,
        health: s.health,
        runtime: {
          fills: s.runtime && s.runtime.fills,
          ticks: s.runtime && s.runtime.ticks,
          openOrders: ((s.runtime && s.runtime.openOrders) || []).length,
          lastError: s.runtime && s.runtime.lastError,
          rejectCount: s.runtime && s.runtime.rejectCount,
          reconcileFailCount: s.runtime && s.runtime.reconcileFailCount,
          dayLedger: s.runtime && s.runtime.dayLedger,
        },
      })),
    };
    fs.writeFileSync(
      path.join(dir, "ops-summary.json"),
      JSON.stringify(meta, null, 2),
      "utf8"
    );

    for (const s of strategies) {
      const exported = this.exportFillsCsv(s.id);
      fs.writeFileSync(
        path.join(dir, `fills-${s.id}.csv`),
        exported.csv,
        "utf8"
      );
    }

    const ledgerLines = [
      "strategyId,name,day,fills,fees,rejects,reconcileFails,ticksOk,ticksFail",
    ];
    for (const d of durability) {
      for (const row of d.dayLedger || []) {
        ledgerLines.push(
          [
            d.id,
            JSON.stringify(d.name || ""),
            row.day,
            row.fills || 0,
            row.fees || 0,
            row.rejects || 0,
            row.reconcileFails || 0,
            row.ticksOk || 0,
            row.ticksFail || 0,
          ].join(",")
        );
      }
    }
    fs.writeFileSync(
      path.join(dir, "durability-ledger.csv"),
      ledgerLines.join("\n"),
      "utf8"
    );

    return { ok: true, path: dir, strategies: strategies.length };
  }

  async _pollTelegramCommands() {
    const cfg = this.getTelegramConfig();
    if (!cfg.enabled || !cfg.botToken || !cfg.chatId) return;
    const url = `https://api.telegram.org/bot${cfg.botToken}/getUpdates?timeout=0&limit=20&offset=${this._tgOffset || 0}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) return;
    const data = await r.json();
    const updates = (data && data.result) || [];
    for (const u of updates) {
      const updId = Number(u.update_id) + 1;
      if (updId > this._tgOffset) this._tgOffset = updId;
      const msg = u.message || u.edited_message;
      if (!msg || !msg.text) continue;
      const chatId = String(msg.chat && msg.chat.id);
      if (chatId !== String(cfg.chatId)) continue;
      const text = String(msg.text || "").trim();
      const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, "");
      if (cmd === "/stop" || cmd === "/stopall") {
        const result = await this.stopAll();
        await this._tgReply(
          cfg,
          `已远程停止 ${result.stopped || 0} 个策略`
        );
      } else if (cmd === "/status" || cmd === "/health") {
        const h = await this.healthSnapshot();
        const lines = [
          `HummingbotPC 状态 · 运行中 ${h.running}`,
          ...h.strategies.slice(0, 8).map((s) => {
            const ex =
              s.openExchange == null
                ? "—"
                : s.openExchange < 0
                  ? "?"
                  : String(s.openExchange);
            return `${s.name}: ${s.status} 挂单L${s.openLocal}/X${ex}${s.mismatch ? "⚠" : ""} 空闲${Number(s.idleHours || 0).toFixed(1)}h`;
          }),
        ];
        await this._tgReply(cfg, lines.join("\n"));
      } else if (cmd === "/help") {
        await this._tgReply(
          cfg,
          "命令：/stop 停止全部 · /status 健康摘要 · /help"
        );
      }
    }
    try {
      this.db.setState("telegram_update_offset", String(this._tgOffset || 0));
    } catch {
      /* ignore */
    }
  }

  async _tgReply(cfg, text) {
    const url = `https://api.telegram.org/bot${cfg.botToken}/sendMessage`;
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text: String(text || "").slice(0, 3500),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
  }

  // --- internals ---

  _freshRuntime() {
    return {
      startedAt: "",
      lastTickAt: "",
      ticks: 0,
      fills: 0,
      lastError: "",
      lastMid: 0,
      rounds: 0,
      dayKey: dayKey(),
      dayStableSpent: 0,
      dayStablePnL: 0,
      dayOrders: 0,
      consecFails: 0,
      consecRejects: 0,
      consecReconcileFails: 0,
      rejectCount: 0,
      reconcileFailCount: 0,
      reconcileOkCount: 0,
      ticksOk: 0,
      ticksFail: 0,
      healPauseCount: 0,
      sessionStartedAt: "",
      dayLedger: [],
      linkOk: true,
      consecOffline: 0,
      offlinePaused: false,
      lastLinkAt: "",
      lastLinkDetail: "",
      lastExchangeBaseFree: null,
      lastExchangeSyncAt: "",
      // position / pnl
      basePos: 0,
      avgEntry: 0,
      quoteSpent: 0,
      quoteRecv: 0,
      realizedPnl: 0,
      feesPaidQuote: 0,
      fillsLog: [],
      lastFillAt: "",
      openOrders: [],
      alerts: [],
      posInited: true,
    };
  }

  _ensureDayLedger(rt) {
    const key = dayKey();
    let log = Array.isArray(rt.dayLedger) ? rt.dayLedger.slice() : [];
    let cur = log.find((x) => x.day === key);
    if (!cur) {
      cur = {
        day: key,
        fills: 0,
        fees: 0,
        rejects: 0,
        reconcileFails: 0,
        ticksOk: 0,
        ticksFail: 0,
        cashHint: 0,
      };
      log.push(cur);
      while (log.length > 45) log.shift();
      rt.dayLedger = log;
    }
    return cur;
  }

  _noteReject(inst, reason) {
    const rt = inst.runtime || this._freshRuntime();
    rt.rejectCount = Number(rt.rejectCount || 0) + 1;
    rt.consecRejects = Number(rt.consecRejects || 0) + 1;
    const day = this._ensureDayLedger(rt);
    day.rejects = Number(day.rejects || 0) + 1;
    inst.runtime = rt;
    this._pushAlert(inst, "reject", String(reason || "拒单").slice(0, 200));
    this._maybeHeal(inst, "reject");
  }

  _noteReconcile(inst, ok, detail) {
    const rt = inst.runtime || this._freshRuntime();
    const day = this._ensureDayLedger(rt);
    if (ok) {
      rt.reconcileOkCount = Number(rt.reconcileOkCount || 0) + 1;
      rt.consecReconcileFails = 0;
    } else {
      rt.reconcileFailCount = Number(rt.reconcileFailCount || 0) + 1;
      rt.consecReconcileFails = Number(rt.consecReconcileFails || 0) + 1;
      day.reconcileFails = Number(day.reconcileFails || 0) + 1;
      this._pushAlert(
        inst,
        "warn",
        `对账失败：${String(detail || "").slice(0, 180)}`
      );
      this._maybeHeal(inst, "reconcile");
    }
    inst.runtime = rt;
  }

  /**
   * Auto-heal: pause on reject/reconcile failure streaks to avoid silent burn.
   */
  _maybeHeal(inst, reason) {
    const rt = inst.runtime || {};
    if (inst.status !== "running") return;
    const rejects = Number(rt.consecRejects || 0);
    const reconFails = Number(rt.consecReconcileFails || 0);
    const tickFails = Number(rt.consecFails || 0);
    let shouldPause = false;
    let msg = "";
    if (reason === "reject" && rejects >= 3) {
      shouldPause = true;
      msg = `自愈暂停：连续拒单 ${rejects} 次`;
    } else if (reason === "reconcile" && reconFails >= 2) {
      shouldPause = true;
      msg = `自愈暂停：连续对账失败 ${reconFails} 次`;
    } else if (reason === "tick" && tickFails >= 5) {
      shouldPause = true;
      msg = `自愈暂停：连续 tick 失败 ${tickFails} 次`;
    }
    if (!shouldPause) return;
    rt.healPauseCount = Number(rt.healPauseCount || 0) + 1;
    rt.lastError = msg;
    inst.runtime = rt;
    inst.status = "paused";
    inst.updatedAt = new Date().toISOString();
    this._cancelOpenOrders(inst).catch(() => {});
    this._pushAlert(inst, "breakout", msg);
    const all = this._load();
    const i = all.findIndex((x) => x.id === inst.id);
    if (i >= 0) {
      all[i] = inst;
      this._save(all);
    }
    if (!all.some((x) => x.status === "running")) this.stopTimer();
  }

  durabilitySnapshot(id) {
    const list = id
      ? [this.get(id)].filter(Boolean)
      : this._load();
    return list.map((s) => {
      const rt = s.runtime || {};
      const enriched = this.enrichWithPnl(s);
      const started =
        rt.sessionStartedAt || rt.startedAt || s.createdAt || "";
      const uptimeH = started
        ? Math.max(0, (Date.now() - Date.parse(started)) / 3600000)
        : 0;
      return {
        id: s.id,
        name: s.name,
        mode: s.mode,
        status: s.status,
        uptimeHours: uptimeH,
        ticksOk: rt.ticksOk || 0,
        ticksFail: rt.ticksFail || 0,
        rejectCount: rt.rejectCount || 0,
        consecRejects: rt.consecRejects || 0,
        reconcileOkCount: rt.reconcileOkCount || 0,
        reconcileFailCount: rt.reconcileFailCount || 0,
        consecReconcileFails: rt.consecReconcileFails || 0,
        healPauseCount: rt.healPauseCount || 0,
        fills: rt.fills || 0,
        feesPaid: enriched.pnl && enriched.pnl.feesPaid,
        dayNet: enriched.pnl && enriched.pnl.dayNet,
        weekNet: enriched.pnl && enriched.pnl.weekNet,
        cashPnl: enriched.pnl && enriched.pnl.cashPnl,
        dayLedger: (rt.dayLedger || []).slice(-14),
      };
    });
  }

  _pushAlert(inst, type, message) {
    const rt = inst.runtime || this._freshRuntime();
    const alerts = Array.isArray(rt.alerts) ? rt.alerts.slice() : [];
    const row = {
      ts: new Date().toISOString(),
      type: String(type || "info"),
      message: String(message || "").slice(0, 240),
    };
    alerts.push(row);
    while (alerts.length > 50) alerts.shift();
    rt.alerts = alerts;
    rt.lastAlertAt = row.ts;
    inst.runtime = rt;
    try {
      const raw = this.db.getState("strategy_alerts") || "[]";
      const all = JSON.parse(raw);
      const list = Array.isArray(all) ? all : [];
      list.push({
        ...row,
        strategyId: inst.id,
        strategyName: inst.name,
      });
      while (list.length > 100) list.shift();
      this.db.setState("strategy_alerts", JSON.stringify(list));
    } catch {
      /* ignore alert persist */
    }
    this._notifyTelegram(inst, row).catch(() => {});
    return row;
  }

  getTelegramConfig() {
    try {
      const raw = this.db.getState("telegram_alerts") || "{}";
      const cfg = JSON.parse(raw);
      return {
        enabled: Boolean(cfg.enabled),
        botToken: String(cfg.botToken || ""),
        chatId: String(cfg.chatId || ""),
      };
    } catch {
      return { enabled: false, botToken: "", chatId: "" };
    }
  }

  setTelegramConfig(cfg = {}) {
    const next = {
      enabled: Boolean(cfg.enabled),
      botToken: String(cfg.botToken || "").trim(),
      chatId: String(cfg.chatId || "").trim(),
    };
    this.db.setState("telegram_alerts", JSON.stringify(next));
    if (next.enabled && next.botToken && next.chatId) {
      this.ensureTelegramPoller();
    } else {
      this.stopTelegramPoller();
    }
    return next;
  }

  async _notifyTelegram(inst, row) {
    const cfg = this.getTelegramConfig();
    if (!cfg.enabled || !cfg.botToken || !cfg.chatId) return;
    if (!["breakout", "idle", "warn", "reject"].includes(String(row.type))) {
      return;
    }
    const text = `HummingbotPC [${row.type}]\n${inst.name || inst.id}\n${row.message}\n${row.ts}`;
    const url = `https://api.telegram.org/bot${cfg.botToken}/sendMessage`;
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text: text.slice(0, 3500),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
  }

  getLastBacktest() {
    try {
      const raw = this.db.getState("last_backtest") || "";
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  compareBacktestLive(strategyId) {
    const bt = this.getLastBacktest();
    const live = strategyId
      ? this.enrichWithPnl(this.get(strategyId) || { runtime: this._freshRuntime() })
      : null;
    const portfolio = this.portfolioSummary();
    return {
      backtest: bt,
      live: live
        ? {
            id: live.id,
            name: live.name,
            dayNet: live.pnl && live.pnl.dayNet,
            weekNet: live.pnl && live.pnl.weekNet,
            cashPnl: live.pnl && live.pnl.cashPnl,
            totalPnl: live.pnl && live.pnl.totalPnl,
            feesPaid: live.pnl && live.pnl.feesPaid,
            fills: live.runtime && live.runtime.fills,
          }
        : null,
      portfolio,
    };
  }

  listAlerts(limit = 30) {
    try {
      const raw = this.db.getState("strategy_alerts") || "[]";
      const all = JSON.parse(raw);
      const list = Array.isArray(all) ? all : [];
      return list.slice(-Math.max(1, Number(limit) || 30)).reverse();
    } catch {
      return [];
    }
  }

  clearAlerts() {
    this.db.setState("strategy_alerts", "[]");
    return { ok: true };
  }

  /**
   * Attach mark-to-market pnl snapshot (does not persist mid).
   */
  enrichWithPnl(inst, midPrice) {
    const rt = inst.runtime || this._freshRuntime();
    const mid = Number(midPrice) || Number(rt.lastMid) || 0;
    const basePos = Number(rt.basePos) || 0;
    const avgEntry = Number(rt.avgEntry) || 0;
    const unrealized =
      mid > 0 && basePos !== 0 ? (mid - avgEntry) * basePos : 0;
    const realized = Number(rt.realizedPnl) || 0;
    const feesPaid = Number(rt.feesPaidQuote) || 0;
    const quoteSpent = Number(rt.quoteSpent) || 0;
    const quoteRecv = Number(rt.quoteRecv) || 0;
    const markValue = mid > 0 ? basePos * mid : 0;
    // Cash-style PnL (fees already in spent/recv for paper; listed separately for visibility)
    const cashPnl = quoteRecv - quoteSpent + markValue;
    const periods = this._periodSummary(rt);
    const health = this._rangeHealth(inst, mid);
    return {
      ...inst,
      pnl: {
        basePos,
        avgEntry,
        quoteSpent,
        quoteRecv,
        feesPaid,
        realizedPnl: realized,
        unrealizedPnl: unrealized,
        totalPnl: realized + unrealized,
        cashPnl,
        invested: quoteSpent,
        markPrice: mid,
        dayNet: periods.dayNet,
        weekNet: periods.weekNet,
        dayFees: periods.dayFees,
        weekFees: periods.weekFees,
      },
      health,
      recentFills: (rt.fillsLog || []).slice(-12).reverse(),
    };
  }

  listWithPnl() {
    return this.list().map((s) => this.enrichWithPnl(s));
  }

  /** Aggregate day/week net across all strategies. */
  portfolioSummary() {
    const rows = this.listWithPnl();
    let dayNet = 0;
    let weekNet = 0;
    let dayFees = 0;
    let weekFees = 0;
    let totalPnl = 0;
    let feesPaid = 0;
    for (const s of rows) {
      const p = s.pnl || {};
      dayNet += Number(p.dayNet) || 0;
      weekNet += Number(p.weekNet) || 0;
      dayFees += Number(p.dayFees) || 0;
      weekFees += Number(p.weekFees) || 0;
      totalPnl += Number(p.totalPnl) || 0;
      feesPaid += Number(p.feesPaid) || 0;
    }
    return {
      strategies: rows.length,
      dayNet,
      weekNet,
      dayFees,
      weekFees,
      totalPnl,
      feesPaid,
    };
  }

  getFills(id, limit = 40) {
    const inst = this.get(id);
    if (!inst) throw new Error("策略不存在");
    const log = (inst.runtime && inst.runtime.fillsLog) || [];
    return log.slice(-(Math.max(1, Number(limit) || 40))).reverse();
  }

  _periodSummary(rt) {
    const log = (rt && rt.fillsLog) || [];
    const now = Date.now();
    const dayCut = now - 24 * 3600 * 1000;
    const weekCut = now - 7 * 24 * 3600 * 1000;
    let dayNet = 0;
    let weekNet = 0;
    let dayFees = 0;
    let weekFees = 0;
    for (const f of log) {
      const ts = Date.parse(f.ts || 0) || 0;
      const net = Number(f.realizedDelta) || 0;
      const fee = Number(f.feeQuote) || 0;
      // Net ≈ realized change − fee (fee may already be partially in cash; still useful)
      const rowNet = net - fee;
      if (ts >= weekCut) {
        weekNet += rowNet;
        weekFees += fee;
      }
      if (ts >= dayCut) {
        dayNet += rowNet;
        dayFees += fee;
      }
    }
    return { dayNet, weekNet, dayFees, weekFees };
  }

  _rangeHealth(inst, midPrice) {
    const p = inst.params || {};
    const rt = inst.runtime || {};
    const mid = Number(midPrice) || Number(rt.lastMid) || 0;
    if (inst.templateId !== "grid") {
      const idleH = this._idleHours(rt);
      return {
        kind: "dca",
        level: idleH > 24 ? "warn" : "ok",
        text:
          idleH > 24
            ? `定投空闲 ${idleH.toFixed(1)}h`
            : `定投轮次 ${rt.rounds || 0}`,
        idleHours: idleH,
      };
    }
    const lo = Number(p.lower);
    const hi = Number(p.upper);
    const width = hi - lo;
    if (!(width > 0) || !(mid > 0)) {
      return { kind: "grid", level: "warn", text: "缺少有效区间或中间价" };
    }
    const toLo = ((mid - lo) / width) * 100;
    const toHi = ((hi - mid) / width) * 100;
    const posInRange = Math.min(100, Math.max(0, toLo));
    const basePos = Number(rt.basePos) || 0;
    const avg = Number(rt.avgEntry) || 0;
    const idleH = this._idleHours(rt);
    let level = "ok";
    const notes = [];
    if (mid < lo || mid > hi) {
      level = "bad";
      notes.push("已破位");
    } else if (toLo < 12 || toHi < 12) {
      level = "warn";
      notes.push(toLo < toHi ? "贴近下沿" : "贴近上沿");
    }
    if (basePos > 0 && avg > 0 && mid < avg * 0.97) {
      level = level === "bad" ? "bad" : "warn";
      notes.push("浮亏偏仓");
    }
    if (idleH >= 12 && Number(rt.fills || 0) > 0) {
      level = level === "bad" ? "bad" : "warn";
      notes.push(`空闲${idleH.toFixed(1)}h`);
    }
    if (!notes.length) notes.push("区间正常");
    return {
      kind: "grid",
      level,
      text: notes.join(" · "),
      mid,
      lower: lo,
      upper: hi,
      pctFromLower: posInRange,
      pctToUpper: toHi,
      idleHours: idleH,
    };
  }

  _idleHours(rt) {
    const last = rt.lastFillAt || rt.lastTickAt || rt.startedAt || "";
    const ts = Date.parse(last || 0);
    if (!ts) return 0;
    return Math.max(0, (Date.now() - ts) / 3600000);
  }

  _applyFillToPos(inst, { side, amount, price, quoteFlow, feeQuote, orderId }) {
    const rt = inst.runtime || this._freshRuntime();
    let basePos = Number(rt.basePos) || 0;
    let avgEntry = Number(rt.avgEntry) || 0;
    let quoteSpent = Number(rt.quoteSpent) || 0;
    let quoteRecv = Number(rt.quoteRecv) || 0;
    let realized = Number(rt.realizedPnl) || 0;
    let feesPaid = Number(rt.feesPaidQuote) || 0;
    const amt = Number(amount) || 0;
    const px = Number(price) || 0;
    const qFlow =
      quoteFlow != null ? Number(quoteFlow) : amt * px;
    const fee = Math.max(0, Number(feeQuote) || 0);
    const realizedBefore = realized;
    const sideU = String(side).toUpperCase();

    if (sideU === "BUY" && amt > 0) {
      const costBasis = avgEntry * basePos + qFlow;
      basePos += amt;
      avgEntry = basePos > 1e-12 ? costBasis / basePos : 0;
      quoteSpent += qFlow;
    } else if (sideU === "SELL" && amt > 0) {
      realized += (px - avgEntry) * amt;
      basePos = Math.max(0, basePos - amt);
      if (basePos <= 1e-12) {
        basePos = 0;
        avgEntry = 0;
      }
      quoteRecv += qFlow;
    }
    if (fee > 0) feesPaid += fee;
    const realizedDelta = realized - realizedBefore;
    const entry = {
      ts: new Date().toISOString(),
      side: sideU,
      price: px,
      amount: amt,
      quoteFlow: qFlow,
      feeQuote: fee,
      realizedDelta,
      orderId: orderId ? String(orderId) : "",
    };
    const log = Array.isArray(rt.fillsLog) ? rt.fillsLog.slice() : [];
    log.push(entry);
    while (log.length > 200) log.shift();
    rt.fillsLog = log;
    rt.lastFillAt = entry.ts;
    rt.basePos = basePos;
    rt.avgEntry = avgEntry;
    rt.quoteSpent = quoteSpent;
    rt.quoteRecv = quoteRecv;
    rt.realizedPnl = realized;
    rt.feesPaidQuote = feesPaid;
    inst.runtime = rt;
  }

  _load() {
    try {
      const raw = this.db.getState(STORE_KEY) || "[]";
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  _save(list) {
    this.db.setState(STORE_KEY, JSON.stringify(list || []));
  }

  _validateParams(templateId, p) {
    if (templateId === "grid") {
      if (!(Number(p.upper) > Number(p.lower)))
        throw new Error("网格上沿必须大于下沿");
      if (!(Number(p.amountPerGrid) > 0)) throw new Error("每格数量无效");
      if (!(Number(p.grids) >= 1)) throw new Error("格数至少为 1");
    } else if (templateId === "dca") {
      if (!(Number(p.amountStable) > 0)) throw new Error("定投金额无效");
      if (!(Number(p.intervalSec) >= 3)) throw new Error("定投间隔至少 3 秒");
      if (!(Number(p.maxRounds) >= 1)) throw new Error("最大轮次无效");
    }
  }

  async _cexClient(venue) {
    if (this.getCexClient) return this.getCexClient(venue);
    if (this.getBinanceClient) return this.getBinanceClient();
    throw new Error("未配置 CEX 执行器");
  }

  async _assertLiveReady(inst) {
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    if (venue.venue_kind === "cex") {
      const label = venue.label || venue.connector || "CEX";
      const client = await this._cexClient(venue);
      const info = await client.testCredentials();
      if (!info.can_trade) throw new Error(`${label} API 无交易权限`);
      return;
    }
    if (venue.venue_kind === "dex") {
      const gateway = this.getGateway && this.getGateway();
      if (!gateway) throw new Error("Gateway 未就绪");
      if (!(await gateway.ping())) {
        const started = await gateway.ensureStarted();
        if (!started.ok) throw new Error(started.error || "Gateway 离线");
      }
      const w = this.getDexWallet && this.getDexWallet(venue);
      if (!w) throw new Error("请先生成托管地址");
      if (!Number(w.gateway_bound || 0)) throw new Error("请先绑定 Gateway");
      return;
    }
    throw new Error("当前场所不支持实盘策略");
  }

  _riskBeforeOrder(inst, { notional, baseDelta }) {
    const risk = inst.risk || {};
    const rt = inst.runtime || this._freshRuntime();
    if (rt.dayKey !== dayKey()) {
      rt.dayKey = dayKey();
      rt.dayStableSpent = 0;
      rt.dayStablePnL = 0;
      rt.dayOrders = 0;
    }
    const maxOrder = Number(risk.maxNotionalPerOrder) || 0;
    if (maxOrder > 0 && notional > maxOrder + 1e-12) {
      throw new Error(
        `风控：单笔名义 ${notional.toFixed(2)} 超过上限 ${maxOrder}`
      );
    }
    const maxOrders = Number(risk.maxOrdersPerDay) || 0;
    if (maxOrders > 0 && Number(rt.dayOrders || 0) >= maxOrders) {
      throw new Error(`风控：今日下单次数已达上限 ${maxOrders}`);
    }
    const maxBase = Number(risk.maxBaseHold) || 0;
    if (maxBase > 0 && Number(baseDelta || 0) > 0) {
      let curBase = Number(rt.basePos || 0);
      if (inst.mode === "paper") {
        const paper = getPaperState(this.db);
        curBase = Number(paper.native) || 0;
      }
      const nextBase = curBase + Number(baseDelta || 0);
      if (nextBase > maxBase + 1e-12) {
        throw new Error(`风控：基础币持仓将超过上限 ${maxBase}`);
      }
    }
    const maxDaily = Number(risk.maxDailyLossStable) || 0;
    if (maxDaily > 0) {
      // Spend budget (stable outlay) + realized day loss soft stop
      if (Number(rt.dayStableSpent) + notional > maxDaily + 1e-12) {
        throw new Error(`风控：超过日稳定币预算 ${maxDaily}`);
      }
      const dayLoss = Math.max(0, -Number(rt.dayStablePnL || 0));
      if (dayLoss >= maxDaily) {
        throw new Error(`风控：今日已实现亏损达上限 ${maxDaily}`);
      }
    }
    inst.runtime = rt;
  }

  /**
   * Free (available) balance for one asset on CEX.
   */
  async _cexFreeBalance(venue, asset) {
    const client = await this._cexClient(venue);
    const sym = String(asset || "").toUpperCase();
    if (!sym) return 0;
    if (typeof client.freeBalances === "function") {
      const free = await client.freeBalances([sym]);
      return Number(free[sym] || 0);
    }
    const tot = await client.balances([sym]);
    return Number(tot[sym] || 0);
  }

  /**
   * Pre-order free-balance gate for live CEX.
   */
  async _assertFreeBalance(inst, { side, amountBase, price, amountQuote }) {
    if (inst.mode !== "live") return;
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    if (!venue || venue.venue_kind !== "cex") return;
    const p = inst.params || {};
    const base = String(p.base || "").toUpperCase();
    const quote = String(p.quote || "").toUpperCase();
    const px = Number(price) || 0;
    const amtBase =
      amountBase != null
        ? Number(amountBase)
        : px > 0
          ? Number(amountQuote) / px
          : 0;
    const notional =
      amountQuote != null ? Number(amountQuote) : amtBase * px;
    const sideU = String(side || "").toUpperCase();
    try {
      if (sideU === "BUY") {
        const need = notional * 1.002;
        const freeQ = await this._cexFreeBalance(venue, quote);
        if (freeQ + 1e-12 < need) {
          throw new Error(
            `余额不足：${quote} 可用 ${freeQ}，买入约需 ${need.toFixed(6)}`
          );
        }
      } else if (sideU === "SELL") {
        const freeB = await this._cexFreeBalance(venue, base);
        if (freeB + 1e-12 < amtBase) {
          throw new Error(
            `余额不足：${base} 可用 ${freeB}，卖出需要 ${amtBase}`
          );
        }
      }
    } catch (e) {
      if (/余额不足/.test(String(e.message || e))) throw e;
      // Soft: network blip on balance query → note link, still block order
      if (this._isNetworkError(e.message || e)) {
        this._noteLink(inst.id, false, e.message || e);
      }
      throw new Error(`下单前余额检查失败：${e.message || e}`);
    }
  }

  _bumpDayOrders(inst) {
    const rt = inst.runtime || this._freshRuntime();
    if (rt.dayKey !== dayKey()) {
      rt.dayKey = dayKey();
      rt.dayStableSpent = 0;
      rt.dayStablePnL = 0;
      rt.dayOrders = 0;
    }
    rt.dayOrders = Number(rt.dayOrders || 0) + 1;
    inst.runtime = rt;
  }

  async _resolveMid(inst, opts) {
    if (opts.mid != null && Number(opts.mid) > 0) return Number(opts.mid);
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const p = inst.params;

    if (
      inst.mode === "live" &&
      venue.venue_kind === "cex" &&
      (this.getCexClient || this.getBinanceClient)
    ) {
      const client = await this._cexClient(venue);
      const px = await client.tickerPrice(
        cexSymbol(venue.connector, p.base, p.quote)
      );
      if (px > 0) return px;
    }

    if (inst.mode === "live" && venue.venue_kind === "dex" && this.getGateway) {
      try {
        const q = await quoteDex(this.getGateway(), venue, {
          base: p.base,
          quote: p.quote,
          side: "SELL",
          amount: Number(p.amountPerGrid || p.amountStable / 3000 || 0.01),
        });
        if (q.price > 0) return q.price;
      } catch {
        /* fall through */
      }
    }

    if (inst.runtime && Number(inst.runtime.lastMid) > 0) {
      const base = Number(inst.runtime.lastMid);
      if (inst.mode === "paper") {
        const jitter = 1 + (Math.random() * 0.02 - 0.01);
        return base * jitter;
      }
      return base;
    }
    return defaultMid(inst.venueId || this.getVenueId());
  }

  async _tickOne(inst, opts) {
    if (inst.mode === "paper") {
      const paper = getPaperState(this.db);
      if (!paper.enabled) throw new Error("模拟盘未启用");
    }

    if (inst.templateId === "grid") {
      return this._tickGrid(inst, opts);
    }
    if (inst.templateId === "dca") {
      return this._tickDca(inst, opts);
    }
    throw new Error("未实现的模板");
  }

  async _place(inst, { side, amountBase, amountQuote, price }) {
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const p = inst.params;
    const notional =
      amountQuote != null
        ? Number(amountQuote)
        : Number(amountBase) * Number(price);
    this._riskBeforeOrder(inst, {
      notional,
      baseDelta: side === "BUY" ? Number(amountBase || notional / price) : -Number(amountBase || 0),
    });
    await this._assertFreeBalance(inst, {
      side,
      amountBase,
      amountQuote,
      price,
    });

    if (inst.mode === "paper") {
      const paper = getPaperState(this.db);
      const amt =
        amountBase != null
          ? Number(amountBase)
          : Number(amountQuote) / Number(price);
      const r = applySimSwap(paper, { side, amount: amt, price });
      setPaperState(this.db, { native: r.native, stable: r.stable });
      const paperOid = `PAPER-${inst.id}-${Date.now()}`;
      this.addTrade({
        side,
        base_token: p.base,
        quote_token: p.quote,
        amount_in: r.amountIn,
        amount_out: r.amountOut,
        tx_or_order: paperOid,
        status: "sim",
        detail: `[模拟][策略:${inst.name}] sid=${inst.id} px=${price} fee=${r.feeQuote || 0}`,
      });
      if (side === "BUY") {
        inst.runtime.dayStableSpent =
          Number(inst.runtime.dayStableSpent || 0) + Number(r.amountIn);
      }
      this._bumpDayOrders(inst);
      const quoteFlow =
        side === "BUY" ? Number(r.amountIn) : Number(r.amountOut);
      const feeQuote = Number(r.feeQuote) || 0;
      this._applyFillToPos(inst, {
        side,
        amount: amt,
        price,
        quoteFlow,
        feeQuote,
        orderId: paperOid,
      });
      return {
        fill: {
          side,
          price,
          amount: amt,
          amountIn: r.amountIn,
          amountOut: r.amountOut,
          feeQuote,
          orderId: paperOid,
        },
      };
    }

    // LIVE
    if (venue.venue_kind === "cex") {
      const client = await this._cexClient(venue);
      const exec = await executeCexMarket(
        client,
        {
          base: p.base,
          quote: p.quote,
          side,
          amountBase,
          amountQuote,
        },
        venue.connector
      );
      const filledBase = Number(exec.executedQty || amountBase || 0);
      const filledQuote = Number(exec.cumQuote || amountQuote || notional);
      let feeQuote = extractCexFeeQuote(exec.raw, {
        quote: p.quote,
        base: p.base,
        price: filledBase > 0 ? filledQuote / filledBase : price,
      });
      if (!(feeQuote > 0)) {
        feeQuote = estimateFeeQuote(
          filledQuote || notional,
          this.feeBps("market", venue.id)
        );
      }
      this.addTrade({
        side,
        base_token: p.base,
        quote_token: p.quote,
        amount_in:
          side === "BUY"
            ? String(exec.cumQuote || amountQuote || "")
            : String(exec.executedQty || amountBase || ""),
        amount_out:
          side === "BUY"
            ? String(exec.executedQty || "")
            : String(exec.cumQuote || ""),
        tx_or_order: exec.orderId,
        status: "live",
        detail: `[实盘][策略:${inst.name}] sid=${inst.id} [${venue.connector}] fee≈${feeQuote.toFixed(6)} ${JSON.stringify(exec.raw).slice(0, 320)}`,
      });
      if (side === "BUY") {
        inst.runtime.dayStableSpent =
          Number(inst.runtime.dayStableSpent || 0) + filledQuote;
      }
      this._bumpDayOrders(inst);
      const avgPx = filledBase > 0 ? filledQuote / filledBase : price;
      this._applyFillToPos(inst, {
        side,
        amount: filledBase || amountBase,
        price: avgPx,
        quoteFlow: filledQuote,
        feeQuote,
        orderId: exec.orderId,
      });
      return {
        fill: {
          side,
          price: avgPx,
          amount: filledBase || amountBase,
          amountIn: exec.cumQuote || String(amountQuote || ""),
          amountOut: exec.executedQty,
          orderId: exec.orderId,
          feeQuote,
        },
      };
    }

    if (venue.venue_kind === "dex") {
      const gateway = this.getGateway();
      const wallet = this.getDexWallet(venue);
      const amt =
        amountBase != null
          ? Number(amountBase)
          : Number(amountQuote) / Number(price);
      const exec = await executeDexSwap(gateway, venue, wallet, {
        base: p.base,
        quote: p.quote,
        side,
        amount: amt,
        slippagePct: Number(p.slippagePct || 1),
      });
      const feeQuote = estimateFeeQuote(
        notional,
        this.feeBps("market", venue.id)
      );
      this.addTrade({
        side,
        base_token: p.base,
        quote_token: p.quote,
        amount_in: String(side === "SELL" ? amt : amountQuote || notional),
        amount_out: "",
        tx_or_order: exec.orderId,
        status: "live",
        detail: `[实盘][策略:${inst.name}] sid=${inst.id} [dex/${exec.poolType}] fee≈${feeQuote.toFixed(6)} ${JSON.stringify(exec.raw).slice(0, 320)}`,
      });
      if (side === "BUY") {
        inst.runtime.dayStableSpent =
          Number(inst.runtime.dayStableSpent || 0) + Number(notional);
      }
      this._bumpDayOrders(inst);
      this._applyFillToPos(inst, {
        side,
        amount: amt,
        price,
        quoteFlow: notional,
        feeQuote,
        orderId: exec.orderId,
      });
      return {
        fill: {
          side,
          price,
          amount: amt,
          orderId: exec.orderId,
          feeQuote,
        },
      };
    }

    throw new Error("无法执行订单");
  }

  async _cancelOpenOrders(inst) {
    const rt = inst.runtime || this._freshRuntime();
    const open = Array.isArray(rt.openOrders) ? rt.openOrders.slice() : [];
    if (!open.length) return;
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const p = inst.params || {};
    if (inst.mode === "live" && venue.venue_kind === "cex") {
      try {
        const client = await this._cexClient(venue);
        for (const o of open) {
          if (!o.orderId || String(o.orderId).startsWith("PAPER-")) continue;
          try {
            await cancelCexOrder(
              client,
              { base: p.base, quote: p.quote, orderId: o.orderId },
              venue.connector
            );
          } catch {
            /* already gone */
          }
        }
      } catch {
        /* ignore cancel batch errors */
      }
    }
    rt.openOrders = [];
    inst.runtime = rt;
  }

  _orderType(inst) {
    const t = String((inst.params && inst.params.orderType) || "limit").toLowerCase();
    return t === "market" ? "market" : "limit";
  }

  async _tickGrid(inst, opts) {
    const mid = await this._resolveMid(inst, opts);
    const p = inst.params;
    const fills = [];

    const lo = Number(p.lower);
    const hi = Number(p.upper);
    if (mid < lo || mid > hi) {
      await this._cancelOpenOrders(inst).catch(() => {});
      inst.status = "stopped";
      inst.runtime.lastError = `破位自动停：中间价 ${Number(mid).toFixed(4)} 离开区间 [${lo}, ${hi}]`;
      inst.runtime.lastMid = mid;
      inst.runtime.lastTickAt = new Date().toISOString();
      inst.updatedAt = new Date().toISOString();
      this._pushAlert(
        inst,
        "breakout",
        inst.runtime.lastError
      );
      return {
        ok: true,
        inst,
        mid,
        fills: [],
        breakout: true,
      };
    }

    // idle alert (once per ~6h window via lastAlert type)
    const idleH = this._idleHours(inst.runtime || {});
    if (idleH >= 12 && Number(inst.runtime.fills || 0) > 0) {
      const alerts = (inst.runtime.alerts || []).slice(-3);
      const recentIdle = alerts.some(
        (a) =>
          a.type === "idle" &&
          Date.now() - Date.parse(a.ts || 0) < 6 * 3600 * 1000
      );
      if (!recentIdle) {
        this._pushAlert(
          inst,
          "idle",
          `策略「${inst.name}」已空闲 ${idleH.toFixed(1)} 小时无新成交`
        );
      }
    }

    if (this._orderType(inst) === "limit") {
      return this._tickGridLimit(inst, opts, mid);
    }

    if (opts.fullRound && inst.mode === "paper") {
      const paper = getPaperState(this.db);
      const round = runGridSimRound(paper, p, mid);
      setPaperState(this.db, {
        native: round.paper.native,
        stable: round.paper.stable,
      });
      for (const f of round.fills) {
        this.addTrade({
          side: f.side,
          base_token: p.base,
          quote_token: p.quote,
          amount_in: f.amountIn,
          amount_out: f.amountOut,
          tx_or_order: `STRAT-GRID-${inst.id}-${Date.now()}`,
          status: "sim",
          detail: `[模拟][策略:${inst.name}] sid=${inst.id} grid px=${f.price} mid=${mid} fee=${f.feeQuote || 0}`,
        });
        const qFlow =
          f.side === "BUY" ? Number(f.amountIn) : Number(f.amountOut);
        this._applyFillToPos(inst, {
          side: f.side,
          amount: f.amount,
          price: f.price,
          quoteFlow: qFlow,
          feeQuote: f.feeQuote,
          orderId: `STRAT-GRID-${inst.id}`,
        });
      }
      this._markTick(inst, mid, round.fills.length);
      return {
        ok: true,
        inst,
        mid,
        fills: round.fills,
        paper: getPaperState(this.db),
      };
    }

    const prices = gridPrices(p.lower, p.upper, p.grids);
    const below = [...prices].filter((x) => x < mid).pop();
    const above = prices.find((x) => x > mid);
    const amount = Number(p.amountPerGrid);

    const sides =
      inst.mode === "live"
        ? mid < (Number(p.lower) + Number(p.upper)) / 2
          ? [["BUY", below]]
          : [["SELL", above]]
        : [
            ["BUY", below],
            ["SELL", above],
          ];

    for (const [side, px] of sides) {
      if (px == null) continue;
      try {
        const placed = await this._place(inst, {
          side,
          amountBase: amount,
          price: px,
        });
        if (placed.fill) fills.push({ ...placed.fill, price: px });
      } catch (e) {
        if (inst.mode === "live") throw e;
      }
    }

    this._markTick(inst, mid, fills.length);
    return {
      ok: true,
      inst,
      mid,
      fills,
      paper: inst.mode === "paper" ? getPaperState(this.db) : undefined,
    };
  }

  /**
   * Resting limit grid: maintain open buy-below / sell-above; fill on cross (paper) or poll (CEX).
   * DEX live limit not supported — falls back with alert once.
   */
  async _tickGridLimit(inst, opts, mid) {
    const p = inst.params;
    const venue = this.getVenue(inst.venueId || this.getVenueId());
    const amount = Number(p.amountPerGrid);
    const prices = gridPrices(p.lower, p.upper, p.grids);
    const fills = [];
    const rt = inst.runtime || this._freshRuntime();
    let open = Array.isArray(rt.openOrders) ? rt.openOrders.slice() : [];

    if (inst.mode === "live" && venue.venue_kind === "dex") {
      this._pushAlert(
        inst,
        "warn",
        "DEX 暂不支持限价网格，请改 orderType=market 或换 CEX"
      );
      inst.runtime.lastError = "DEX 不支持限价网格";
      this._markTick(inst, mid, 0);
      return { ok: false, inst, mid, fills: [], error: inst.runtime.lastError };
    }

    // 1) detect fills
    const stillOpen = [];
    for (const o of open) {
      let filled = false;
      let fillAmt = Number(o.amount) || amount;
      let fillPx = Number(o.price) || 0;
      let feeQuote = 0;
      let orderId = o.orderId || "";

      if (inst.mode === "paper" || String(orderId).startsWith("PAPER-")) {
        if (o.side === "BUY" && mid <= fillPx) filled = true;
        if (o.side === "SELL" && mid >= fillPx) filled = true;
        if (filled) {
          try {
            const paper = getPaperState(this.db);
            const r = applySimSwap(paper, {
              side: o.side,
              amount: fillAmt,
              price: fillPx,
            });
            setPaperState(this.db, { native: r.native, stable: r.stable });
            feeQuote = Number(r.feeQuote) || 0;
            const quoteFlow =
              o.side === "BUY" ? Number(r.amountIn) : Number(r.amountOut);
            this.addTrade({
              side: o.side,
              base_token: p.base,
              quote_token: p.quote,
              amount_in: r.amountIn,
              amount_out: r.amountOut,
              tx_or_order: orderId,
              status: "sim",
              detail: `[模拟限价][策略:${inst.name}] sid=${inst.id} px=${fillPx}`,
            });
            this._applyFillToPos(inst, {
              side: o.side,
              amount: fillAmt,
              price: fillPx,
              quoteFlow,
              feeQuote,
              orderId,
            });
            fills.push({
              side: o.side,
              price: fillPx,
              amount: fillAmt,
              feeQuote,
              orderId,
            });
          } catch {
            stillOpen.push(o); // insufficient — keep resting
            continue;
          }
        } else {
          stillOpen.push(o);
        }
        continue;
      }

      // live CEX: poll order (supports partial fills)
      try {
        const client = await this._cexClient(venue);
        if (typeof client.getOrder === "function") {
          const sym = cexSymbol(venue.connector, p.base, p.quote);
          const det = await client.getOrder({
            symbol: sym,
            orderId,
          });
          const status = String(det.status || det.state || "").toUpperCase();
          const exec = Number(det.executedQty || det.accFillSz || 0);
          const prevFilled = Number(o.filledQty || 0);
          const delta = Math.max(0, exec - prevFilled);
          const origQty = Number(o.origQty || o.amount || amount);

          if (
            status === "CANCELED" ||
            status === "EXPIRED" ||
            status === "REJECTED"
          ) {
            if (delta > 1e-12) {
              const avg =
                Number(det.avgPx || 0) ||
                (Number(det.cummulativeQuoteQty) > 0 && exec > 0
                  ? Number(det.cummulativeQuoteQty) / exec
                  : fillPx);
              const quoteFlow = delta * (avg || fillPx);
              const feePart =
                estimateFeeQuote(quoteFlow, this.feeBps("limit", venue.id));
              this.addTrade({
                side: o.side,
                base_token: p.base,
                quote_token: p.quote,
                amount_in:
                  o.side === "BUY" ? String(quoteFlow) : String(delta),
                amount_out:
                  o.side === "BUY" ? String(delta) : String(quoteFlow),
                tx_or_order: orderId,
                status: "live",
                detail: `[实盘限价部分][策略:${inst.name}] sid=${inst.id} Δ=${delta}`,
              });
              this._applyFillToPos(inst, {
                side: o.side,
                amount: delta,
                price: avg || fillPx,
                quoteFlow,
                feeQuote: feePart,
                orderId,
              });
              fills.push({
                side: o.side,
                price: avg || fillPx,
                amount: delta,
                feeQuote: feePart,
                orderId,
                partial: true,
              });
            }
            /* drop canceled remainder */
          } else if (delta > 1e-12) {
            const avg =
              Number(det.avgPx || 0) ||
              (Number(det.cummulativeQuoteQty) > 0 && exec > 0
                ? Number(det.cummulativeQuoteQty) / exec
                : fillPx);
            fillPx = avg || fillPx;
            const quoteFlow = delta * fillPx;
            feeQuote =
              extractCexFeeQuote(det, {
                quote: p.quote,
                base: p.base,
                price: fillPx,
              }) || estimateFeeQuote(quoteFlow, this.feeBps("limit", venue.id));
            // scale fee to delta if full commission returned
            if (exec > delta && feeQuote > 0) {
              feeQuote = feeQuote * (delta / exec);
            }
            this.addTrade({
              side: o.side,
              base_token: p.base,
              quote_token: p.quote,
              amount_in:
                o.side === "BUY" ? String(quoteFlow) : String(delta),
              amount_out:
                o.side === "BUY" ? String(delta) : String(quoteFlow),
              tx_or_order: orderId,
              status: "live",
              detail: `[实盘限价][策略:${inst.name}] sid=${inst.id} px=${fillPx} exec=${exec}/${origQty}`,
            });
            this._applyFillToPos(inst, {
              side: o.side,
              amount: delta,
              price: fillPx,
              quoteFlow,
              feeQuote,
              orderId,
            });
            fills.push({
              side: o.side,
              price: fillPx,
              amount: delta,
              feeQuote,
              orderId,
              partial: status.includes("PARTIAL") || exec + 1e-12 < origQty,
            });
            o.filledQty = exec;
            o.amount = Math.max(0, origQty - exec);
            o.origQty = origQty;
            if (
              status === "FILLED" ||
              status === "CLOSED" ||
              exec + 1e-12 >= origQty
            ) {
              /* fully done — drop */
            } else {
              stillOpen.push(o);
            }
          } else if (
            status === "FILLED" ||
            status === "CLOSED"
          ) {
            /* already accounted */
          } else {
            stillOpen.push(o);
          }
        } else {
          stillOpen.push(o);
        }
      } catch (e) {
        stillOpen.push(o);
        const msg = String(e.message || e);
        if (/filter|精度|NOTIONAL|LOT_SIZE|price/i.test(msg)) {
          this._pushAlert(inst, "reject", `订单查询/精度异常：${msg}`);
        }
      }
    }
    open = stillOpen;

    // 2) cancel wrong-side orders
    const keep = [];
    for (const o of open) {
      const wrong =
        (o.side === "BUY" && Number(o.price) >= mid) ||
        (o.side === "SELL" && Number(o.price) <= mid);
      if (!wrong) {
        keep.push(o);
        continue;
      }
      if (inst.mode === "live" && venue.venue_kind === "cex") {
        try {
          const client = await this._cexClient(venue);
          await cancelCexOrder(
            client,
            { base: p.base, quote: p.quote, orderId: o.orderId },
            venue.connector
          );
        } catch {
          /* ignore */
        }
      }
    }
    open = keep;

    // 3) place missing levels (cap new orders per tick)
    const haveKey = new Set(
      open.map((o) => `${o.side}:${Number(o.price).toFixed(8)}`)
    );
    const wanted = [];
    for (const px of prices) {
      if (px < mid * 0.999999) {
        wanted.push({ side: "BUY", price: px });
      } else if (px > mid * 1.000001) {
        wanted.push({ side: "SELL", price: px });
      }
    }
    // live: place at most 2 new orders per tick to avoid burst
    const maxNew = inst.mode === "live" ? 2 : wanted.length;
    let placedN = 0;
    for (const w of wanted) {
      if (placedN >= maxNew) break;
      const key = `${w.side}:${Number(w.price).toFixed(8)}`;
      if (haveKey.has(key)) continue;
      try {
        if (inst.mode === "paper") {
          const oid = `PAPER-L-${inst.id}-${Date.now()}-${placedN}`;
          open.push({
            side: w.side,
            price: w.price,
            amount,
            origQty: amount,
            filledQty: 0,
            orderId: oid,
            status: "NEW",
          });
          haveKey.add(key);
          placedN += 1;
        } else {
          const notional = Number(amount) * Number(w.price);
          this._riskBeforeOrder(inst, {
            notional,
            baseDelta: w.side === "BUY" ? Number(amount) : -Number(amount),
          });
          await this._assertFreeBalance(inst, {
            side: w.side,
            amountBase: amount,
            price: w.price,
          });
          const client = await this._cexClient(venue);
          const exec = await executeCexLimit(
            client,
            {
              base: p.base,
              quote: p.quote,
              side: w.side,
              amountBase: amount,
              price: w.price,
            },
            venue.connector
          );
          open.push({
            side: w.side,
            price: exec.price || w.price,
            amount: exec.amount || amount,
            origQty: exec.amount || amount,
            filledQty: Number(exec.executedQty || 0),
            orderId: exec.orderId,
            status: exec.status || "NEW",
          });
          haveKey.add(key);
          placedN += 1;
          this._bumpDayOrders(inst);
        }
      } catch (e) {
        const msg = String(e.message || e);
        if (inst.mode === "live") {
          inst.runtime.lastError = msg;
          this._noteReject(inst, `挂单被拒：${msg}`);
        }
        break;
      }
    }

    // successful place path clears reject streak
    if (placedN > 0 && inst.runtime) {
      inst.runtime.consecRejects = 0;
    }
    inst.runtime.openOrders = open;
    if (inst.status === "paused" || inst.status === "error") {
      inst.runtime.lastTickAt = new Date().toISOString();
      inst.runtime.lastMid = mid;
      inst.updatedAt = new Date().toISOString();
      return {
        ok: true,
        inst,
        mid,
        fills,
        openOrders: open.length,
        healed: true,
        paper: inst.mode === "paper" ? getPaperState(this.db) : undefined,
      };
    }
    this._markTick(inst, mid, fills.length);
    return {
      ok: true,
      inst,
      mid,
      fills,
      openOrders: open.length,
      paper: inst.mode === "paper" ? getPaperState(this.db) : undefined,
    };
  }

  async _tickDca(inst, opts) {
    const p = inst.params;
    const intervalSec =
      inst.mode === "live"
        ? Math.max(60, Number(p.intervalSec) || 60)
        : Number(p.intervalSec) || 10;
    const maxRounds = Number(p.maxRounds) || 1;
    const rounds = Number(inst.runtime.rounds || 0);
    if (rounds >= maxRounds) {
      inst.status = "stopped";
      inst.runtime.lastError = "已达最大定投轮次";
      inst.updatedAt = new Date().toISOString();
      return { ok: true, inst, fills: [], done: true };
    }

    const last = inst.runtime.lastTickAt
      ? Date.parse(inst.runtime.lastTickAt)
      : 0;
    const now = Date.now();
    if (!opts.force && last && now - last < intervalSec * 1000) {
      return { ok: true, inst, fills: [], skipped: true };
    }

    const mid = await this._resolveMid(inst, opts);
    const spend = Number(p.amountStable);
    const amountBase = spend / mid;
    const placed = await this._place(inst, {
      side: "BUY",
      amountBase: inst.mode === "paper" ? amountBase : undefined,
      amountQuote: inst.mode === "live" ? spend : undefined,
      price: mid,
    });
    // For live CEX BUY we used quoteOrderQty; for paper used base amount

    inst.runtime.rounds = rounds + 1;
    this._markTick(inst, mid, 1);
    if (inst.runtime.rounds >= maxRounds) inst.status = "stopped";
    return {
      ok: true,
      inst,
      mid,
      fills: placed.fill ? [placed.fill] : [],
      paper: inst.mode === "paper" ? getPaperState(this.db) : undefined,
    };
  }

  _markTick(inst, mid, fillCount) {
    inst.runtime.ticks = Number(inst.runtime.ticks || 0) + 1;
    inst.runtime.fills = Number(inst.runtime.fills || 0) + fillCount;
    inst.runtime.lastTickAt = new Date().toISOString();
    inst.runtime.lastMid = mid;
    inst.runtime.lastError = "";
    inst.runtime.consecFails = 0;
    inst.updatedAt = new Date().toISOString();
  }
}

module.exports = { StrategyEngine, STORE_KEY };
