"use strict";

const path = require("path");
const { app, BrowserWindow, ipcMain, shell, dialog, Menu } = require("electron");
const { LocalStore } = require("../src/core/store");
const { LocalDb } = require("../src/core/db");
const { loadConfig } = require("../src/core/config");
const { loadOrCreateIdentity } = require("../src/core/identity");
const { BakPusher } = require("../src/core/bakPush");
const { GatewayManager } = require("../src/core/gatewayManager");
const { getVenue, listVenues } = require("../src/core/venues");
const { encryptText } = require("../src/core/fernet");
const { generateEvmWallet, generateSolWallet } = require("../src/core/walletGen");
const {
  clientFromSecrets: binanceFromSecrets,
} = require("../src/core/binance");
const {
  clientFromSecrets: okxFromSecrets,
} = require("../src/core/okx");
const { cexSymbol } = require("../src/core/strategy/executor");
const {
  getPaperState,
  setPaperState,
  applySimSwap,
  runGridSimRound,
  defaultMid,
} = require("../src/core/paper");
const { StrategyEngine } = require("../src/core/strategy/engine");

const APP_ROOT = path.join(__dirname, "..");

// Portable 多次双击会留下无窗口僵尸进程并锁住 userData 缓存
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

/** @type {BrowserWindow|null} */
let mainWindow = null;
/** @type {LocalStore|null} */
let store = null;
/** @type {LocalDb|null} */
let db = null;
/** @type {BakPusher|null} */
let bak = null;
/** @type {GatewayManager|null} */
let gateway = null;
/** @type {ReturnType<typeof loadConfig>|null} */
let cfg = null;
/** @type {{site_id:string,site_host:string}|null} */
let identity = null;
/** @type {StrategyEngine|null} */
let strategies = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: "#07110e",
    title: "Hummingbot PC",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(APP_ROOT, "renderer", "index.html"));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

/**
 * @param {any} [venue]
 */
async function withCexClient(venue) {
  const v = venue || getVenue(db.getVenueId());
  if (!v || v.venue_kind !== "cex") {
    throw new Error("当前场所不是 CEX");
  }
  const ex = String(v.connector || "").toLowerCase();
  if (!store || !store.hasExchange(ex)) {
    throw new Error(`请先绑定 ${v.label || ex} API`);
  }
  const sec = store.getSecrets(ex);
  if (ex === "okx") {
    return okxFromSecrets(sec.apiKey, sec.apiSecret, sec.passphrase);
  }
  if (ex === "binance") {
    return binanceFromSecrets(sec.apiKey, sec.apiSecret);
  }
  throw new Error(`不支持的交易所：${ex}`);
}

/** @deprecated */
async function withClient() {
  return withCexClient(getVenue("binance_spot"));
}

function pushBak(note) {
  if (!bak) return Promise.resolve({ ok: false, skipped: true });
  return bak.schedule(note).catch((e) => ({ ok: false, error: String(e.message || e) }));
}

function registerIpc() {
  ipcMain.handle("hb:bootstrap", async () => {
    const venue = getVenue(db.getVenueId());
    const cex =
      venue.venue_kind === "cex"
        ? store.status(venue.connector)
        : store.status(null);
    const gwOnline = gateway ? await gateway.ping() : false;
    const wallets = {
      evm: db.getMainWallet("evm"),
      solana: db.getMainWallet("solana"),
    };
    const walletSlots = {
      evm: db.walletSlotSummary("evm"),
      solana: db.walletSlotSummary("solana"),
    };
    const wallet =
      venue.wallet_kind === "cex"
        ? null
        : wallets[venue.wallet_kind] || db.getMainWallet(venue.wallet_kind);
    return {
      ok: true,
      version: app.getVersion(),
      identity,
      venue,
      venuesDex: listVenues("dex"),
      venuesCex: listVenues("cex"),
      cex,
      termsOk: db.getState("terms_ok") === "1",
      gateway: {
        ...(gateway ? gateway.status() : {}),
        online: gwOnline,
      },
      wallets,
      walletSlots,
      custodyAddCooldownDays: db.getCustodyAddCooldownDays(),
      wallet,
      bak: bak
        ? {
            enabled: true,
            site_id: identity.site_id,
            last: bak.lastResult,
          }
        : { enabled: false },
      trades: db.listTrades(30),
      whitelist: db.listWhitelist(),
      paper: getPaperState(db),
      strategyTemplates: strategies ? strategies.templates() : [],
      strategies: strategies ? strategies.listWithPnl() : [],
      stratSummary: strategies ? strategies.portfolioSummary() : null,
    };
  });

  ipcMain.handle("hb:acceptTerms", async () => {
    db.setState("terms_ok", "1");
    await pushBak("pc-terms");
    return { ok: true };
  });

  ipcMain.handle("hb:setVenue", async (_e, payload) => {
    const id = String((payload && payload.venueId) || "").trim();
    const v = getVenue(id);
    db.setVenueId(v.id);
    await pushBak(`pc-set-venue-${v.id}`);
    return { ok: true, venue: v };
  });

  ipcMain.handle("hb:bind", async (_e, payload) => {
    const venue = getVenue(
      (payload && payload.venueId) || db.getVenueId()
    );
    const ex = String(
      (payload && payload.exchange) || venue.connector || "binance"
    )
      .trim()
      .toLowerCase();
    if (ex !== "binance" && ex !== "okx") {
      throw new Error(`不支持绑定交易所：${ex}`);
    }
    const apiKey = String((payload && payload.apiKey) || "").trim();
    const apiSecret = String((payload && payload.apiSecret) || "").trim();
    const passphrase = String((payload && payload.passphrase) || "").trim();
    const label = String((payload && payload.label) || "").trim();
    const allowWithdraw = Boolean(payload && payload.allowWithdraw);
    if (apiKey.length < 10 || apiSecret.length < 10) {
      throw new Error("API Key / Secret 无效");
    }
    if (ex === "okx" && !passphrase) {
      throw new Error("OKX 需要填写 Passphrase");
    }
    const client =
      ex === "okx"
        ? await okxFromSecrets(apiKey, apiSecret, passphrase)
        : await binanceFromSecrets(apiKey, apiSecret);
    const info = await client.testCredentials();
    store.saveExchange(ex, {
      apiKey,
      apiSecret,
      passphrase: ex === "okx" ? passphrase : "",
      label,
      allowWithdraw,
      meta: info,
    });
    db.upsertCexCredentials({
      exchange: ex,
      apiKeyEnc: encryptText(cfg.custodyFernetKey, apiKey),
      apiSecretEnc: encryptText(cfg.custodyFernetKey, apiSecret),
      apiPassphraseEnc:
        ex === "okx"
          ? encryptText(cfg.custodyFernetKey, passphrase)
          : "",
      label,
      allowWithdraw,
    });
    const venueId = ex === "okx" ? "okx_spot" : "binance_spot";
    db.setVenueId(venueId);
    const bakResult = await pushBak(`pc-cex-bind-${ex}`);
    return {
      ok: true,
      info,
      exchange: ex,
      status: store.status(ex),
      bak: bakResult,
    };
  });

  ipcMain.handle("hb:unbind", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    const ex = String(
      (payload && payload.exchange) ||
        (venue.venue_kind === "cex" ? venue.connector : "binance")
    )
      .trim()
      .toLowerCase();
    store.clearExchange(ex);
    db.clearCexCredentials(ex);
    const bakResult = await pushBak(`pc-cex-unbind-${ex}`);
    return { ok: true, status: store.status(ex), bak: bakResult };
  });

  ipcMain.handle("hb:balances", async () => {
    const venue = getVenue(db.getVenueId());
    const paper = getPaperState(db);

    // Dev paper balances take priority when enabled (DEX overview)
    if (venue.venue_kind === "dex" && paper.enabled) {
      const all = {
        [venue.native_symbol]: paper.native,
        [venue.default_quote]: paper.stable,
      };
      return { ok: true, source: "paper", all, paper };
    }

    // DEX: query chain balances via Gateway (never require Binance API)
    if (venue.venue_kind === "dex") {
      if (!(await gateway.ping())) {
        const started = await gateway.ensureStarted();
        if (!started.ok) throw new Error(started.error || "Gateway 离线，无法查余额");
      }
      const w = db.getMainWallet(venue.wallet_kind);
      if (!w) throw new Error("请先生成托管地址");
      if (!Number(w.gateway_bound || 0)) {
        throw new Error("请先绑定 Gateway 后再刷新链上余额");
      }
      const tokens = Array.from(
        new Set(
          [venue.native_symbol, venue.default_quote, venue.default_base].filter(
            Boolean
          )
        )
      );
      const data = await gateway.request(
        "POST",
        `/chains/${venue.gateway_chain}/balances`,
        {
          network: venue.gateway_network,
          address: w.address,
          tokens,
        }
      );
      const raw = (data && data.balances) || {};
      /** @type {Record<string, string>} */
      const all = {};
      for (const [k, v] of Object.entries(raw)) {
        all[k] = String(v);
      }
      if (Array.isArray(data && data.tokens)) {
        for (const t of data.tokens) {
          if (t && t.symbol != null) all[String(t.symbol)] = String(t.balance);
        }
      }
      const nativeAmt = all[venue.native_symbol] || "0";
      const stableAmt = all[venue.default_quote] || "0";
      if (venue.bal_native_col && venue.bal_stable_col) {
        db.updateDexBalances(venue.wallet_kind, {
          nativeCol: venue.bal_native_col,
          stableCol: venue.bal_stable_col,
          native: nativeAmt,
          stable: stableAmt,
        });
      }
      return {
        ok: true,
        source: "gateway",
        all,
        wallet: db.getMainWallet(venue.wallet_kind),
      };
    }

    const client = await withCexClient(venue);
    const all = await client.balances(null);
    store.markOk(venue.connector, {
      last_balances_at: new Date().toISOString(),
    });
    return { ok: true, source: venue.connector, all };
  });

  ipcMain.handle("hb:paperGet", async () => ({
    ok: true,
    paper: getPaperState(db),
  }));

  ipcMain.handle("hb:paperSet", async (_e, payload) => {
    const p = payload || {};
    const paper = setPaperState(db, {
      enabled: p.enabled,
      native: p.native,
      stable: p.stable,
      grid: p.grid,
    });
    return { ok: true, paper };
  });

  ipcMain.handle("hb:setCustodyCooldown", async (_e, payload) => {
    const days = db.setCustodyAddCooldownDays(
      payload && payload.days != null ? payload.days : 7
    );
    await pushBak("pc-custody-cooldown");
    return {
      ok: true,
      custodyAddCooldownDays: days,
      walletSlots: {
        evm: db.walletSlotSummary("evm"),
        solana: db.walletSlotSummary("solana"),
      },
    };
  });

  ipcMain.handle("hb:dexQuote", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    if (venue.venue_kind !== "dex") throw new Error("仅 DEX 场所支持报价");
    const base = String((payload && payload.base) || venue.default_base).trim();
    const quote = String((payload && payload.quote) || venue.default_quote).trim();
    const side = String((payload && payload.side) || "SELL")
      .trim()
      .toUpperCase();
    const amount = Number((payload && payload.amount) || 0);
    if (!(amount > 0)) throw new Error("请填写有效数量");

    const paper = getPaperState(db);
    const preferPaper = Boolean(payload && payload.forcePaper) || paper.enabled;

    const tryGatewayQuote = async (poolType) => {
      if (!(await gateway.ping())) {
        const started = await gateway.ensureStarted();
        if (!started.ok) throw new Error(started.error || "Gateway 离线");
      }
      return gateway.request(
        "GET",
        `/trading/${poolType}/quote-swap`,
        null,
        {
          chainNetwork: venue.chain_network,
          connector: venue.connector,
          baseToken: base,
          quoteToken: quote,
          amount,
          side,
          slippagePct: Number((payload && payload.slippagePct) || 1),
        }
      );
    };

    if (!preferPaper) {
      try {
        let data;
        try {
          data = await tryGatewayQuote("clmm");
        } catch (e1) {
          data = await tryGatewayQuote("amm");
        }
        const amountOut =
          data.amountOut != null
            ? Number(data.amountOut)
            : data.outAmount != null
              ? Number(data.outAmount)
              : null;
        let price = null;
        if (data.price != null) price = Number(data.price);
        else if (amountOut != null && amount > 0) {
          price = side === "SELL" ? amountOut / amount : amount / amountOut;
        }
        return {
          ok: true,
          source: "gateway",
          base,
          quote,
          side,
          amount,
          price,
          amountOut,
          raw: data,
        };
      } catch (e) {
        // fall through to paper mid if gateway quote fails
        if (!paper.enabled) throw e;
      }
    }

    const mid = defaultMid(venue.id);
    const amountOut =
      side === "SELL" ? amount * mid * 0.999 : amount; // BUY amount is base; cost = amount*mid
    const price = mid;
    return {
      ok: true,
      source: "paper",
      base,
      quote,
      side,
      amount,
      price,
      amountOut: side === "SELL" ? amountOut : amount,
      amountInEst: side === "BUY" ? amount * mid : amount,
      note: "模拟中间价（开发用，非链上报价）",
    };
  });

  ipcMain.handle("hb:paperSimSwap", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    const paper = getPaperState(db);
    if (!paper.enabled) throw new Error("请先在开发者面板启用模拟盘");
    const side = String((payload && payload.side) || "SELL")
      .trim()
      .toUpperCase();
    const amount = String((payload && payload.amount) || "").trim();
    const price = Number((payload && payload.price) || 0);
    const base = String((payload && payload.base) || venue.default_base);
    const quote = String((payload && payload.quote) || venue.default_quote);
    const result = applySimSwap(paper, { side, amount, price });
    setPaperState(db, { native: result.native, stable: result.stable });
    db.addTrade({
      side,
      base_token: base,
      quote_token: quote,
      amount_in: result.amountIn,
      amount_out: result.amountOut,
      tx_or_order: `PAPER-${Date.now()}`,
      status: "sim",
      detail: `[模拟] price=${result.price} venue=${venue.id}`,
    });
    return {
      ok: true,
      paper: getPaperState(db),
      fill: result,
      trades: db.listTrades(30),
    };
  });

  ipcMain.handle("hb:gridSave", async (_e, payload) => {
    const g = payload || {};
    const grid = {
      lower: Number(g.lower),
      upper: Number(g.upper),
      grids: Math.max(1, Math.floor(Number(g.grids) || 5)),
      amountPerGrid: Number(g.amountPerGrid),
      base: String(g.base || ""),
      quote: String(g.quote || ""),
    };
    if (!(grid.upper > grid.lower)) throw new Error("上沿必须大于下沿");
    if (!(grid.amountPerGrid > 0)) throw new Error("每格数量无效");
    const paper = setPaperState(db, { grid });
    return { ok: true, paper };
  });

  ipcMain.handle("hb:gridSimRun", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    const paper = getPaperState(db);
    if (!paper.enabled) throw new Error("请先启用模拟盘");
    const grid = (payload && payload.grid) || paper.grid;
    if (!grid) throw new Error("请先保存网格配置");
    let mid = Number(payload && payload.mid);
    if (!(mid > 0)) mid = defaultMid(venue.id);
    const round = runGridSimRound(paper, grid, mid);
    setPaperState(db, {
      native: round.paper.native,
      stable: round.paper.stable,
      grid,
    });
    for (const f of round.fills) {
      db.addTrade({
        side: f.side,
        base_token: grid.base || venue.default_base,
        quote_token: grid.quote || venue.default_quote,
        amount_in: f.amountIn,
        amount_out: f.amountOut,
        tx_or_order: `GRID-SIM-${Date.now()}-${f.side}`,
        status: "sim",
        detail: `[模拟网格] px=${f.price} mid=${round.mid} venue=${venue.id}`,
      });
    }
    return {
      ok: true,
      mid: round.mid,
      fills: round.fills,
      paper: getPaperState(db),
      trades: db.listTrades(30),
    };
  });

  ipcMain.handle("hb:strategyTemplates", async () => ({
    ok: true,
    templates: strategies.templates(),
  }));

  ipcMain.handle("hb:strategyList", async () => ({
    ok: true,
    strategies: strategies.listWithPnl(),
    paper: getPaperState(db),
    summary: strategies.portfolioSummary(),
  }));

  ipcMain.handle("hb:strategyCreate", async (_e, payload) => {
    const inst = strategies.create(payload || {});
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyUpdate", async (_e, payload) => {
    const id = payload && payload.id;
    const inst = strategies.update(id, payload || {});
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyRemove", async (_e, id) => {
    strategies.remove(id);
    return { ok: true, strategies: strategies.listWithPnl() };
  });

  ipcMain.handle("hb:strategyStart", async (_e, payload) => {
    const id = typeof payload === "string" ? payload : payload && payload.id;
    const opts =
      typeof payload === "object" && payload
        ? {
            mid: payload.mid,
            acceptWarn: Boolean(payload.acceptWarn),
          }
        : {};
    const inst = await strategies.start(id, opts);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
      summary: strategies.portfolioSummary(),
    };
  });

  ipcMain.handle("hb:strategyStop", async (_e, id) => {
    const inst = await strategies.stop(id);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyStopAll", async () => {
    const result = await strategies.stopAll();
    return {
      ok: true,
      stopped: result.stopped,
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyAssessGrid", async (_e, payload) => {
    const assessment = strategies.assessGrid(
      (payload && payload.params) || {},
      payload && payload.venueId
    );
    return { ok: true, assessment };
  });

  ipcMain.handle("hb:strategyPromoteLive", async (_e, payload) => {
    const id = payload && payload.id;
    const inst = strategies.promoteToLive(id, {
      liveAck: Boolean(payload && payload.liveAck),
      scale: payload && payload.scale,
      name: payload && payload.name,
    });
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyRegrid", async (_e, payload) => {
    const id = payload && payload.id;
    const inst = strategies.regridAroundMid(id, payload && payload.mid);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyPreflight", async (_e, payload) => {
    const id = payload && payload.id;
    return strategies.preflight(id, { mid: payload && payload.mid });
  });

  ipcMain.handle("hb:strategyFills", async (_e, payload) => {
    const id = payload && payload.id;
    return {
      ok: true,
      fills: strategies.getFills(id, (payload && payload.limit) || 40),
    };
  });

  ipcMain.handle("hb:strategyFlatten", async (_e, payload) => {
    const id = payload && payload.id;
    const result = await strategies.flatten(id, {
      fraction: payload && payload.fraction,
      mid: payload && payload.mid,
    });
    return {
      ok: true,
      fill: result.fill,
      strategy: result.strategy,
      strategies: strategies.listWithPnl(),
      summary: strategies.portfolioSummary(),
      trades: db.listTrades(50),
    };
  });

  ipcMain.handle("hb:strategySummary", async () => ({
    ok: true,
    summary: strategies.portfolioSummary(),
    strategies: strategies.listWithPnl(),
  }));

  ipcMain.handle("hb:strategyBacktest", async (_e, payload) => {
    const result = await strategies.runBacktest(payload || {});
    return {
      ok: true,
      result,
      compare: strategies.compareBacktestLive(
        payload && payload.compareStrategyId
      ),
    };
  });

  ipcMain.handle("hb:strategyCompare", async (_e, payload) => ({
    ok: true,
    compare: strategies.compareBacktestLive(payload && payload.strategyId),
    lastBacktest: strategies.getLastBacktest(),
  }));

  ipcMain.handle("hb:telegramGet", async () => ({
    ok: true,
    config: strategies.getTelegramConfig(),
  }));

  ipcMain.handle("hb:telegramSet", async (_e, payload) => ({
    ok: true,
    config: strategies.setTelegramConfig(payload || {}),
  }));

  ipcMain.handle("hb:telegramTest", async () => {
    const cfg = strategies.getTelegramConfig();
    if (!cfg.botToken || !cfg.chatId) {
      throw new Error("请先填写 Bot Token 与 Chat ID");
    }
    const url = `https://api.telegram.org/bot${cfg.botToken}/sendMessage`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text: "HummingbotPC 告警测试：连接成功\n可用命令：/stop /status /help",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const t = await r.text();
      throw new Error(`Telegram 发送失败: ${r.status} ${t.slice(0, 160)}`);
    }
    strategies.ensureTelegramPoller();
    return { ok: true };
  });

  ipcMain.handle("hb:strategyReconcile", async (_e, payload) => {
    if (payload && payload.all) {
      const results = await strategies.reconcileAllRunning();
      return {
        ok: true,
        results,
        strategies: strategies.listWithPnl(),
        health: await strategies.healthSnapshot(),
      };
    }
    const id = payload && payload.id;
    const result = await strategies.reconcileOpenOrders(id);
    return {
      ok: true,
      result,
      strategies: strategies.listWithPnl(),
      health: await strategies.healthSnapshot(),
    };
  });

  ipcMain.handle("hb:strategyScan", async (_e, payload) => {
    const scan = await strategies.scanBacktest(payload || {});
    return { ok: true, scan };
  });

  ipcMain.handle("hb:strategyHealth", async () => ({
    ok: true,
    health: await strategies.healthSnapshot(),
  }));

  ipcMain.handle("hb:feeTiersGet", async () => ({
    ok: true,
    tiers: strategies.getFeeTiers(),
  }));

  ipcMain.handle("hb:feeTiersSet", async (_e, payload) => ({
    ok: true,
    tiers: strategies.setFeeTiers(payload || {}),
  }));

  ipcMain.handle("hb:strategyDurability", async (_e, payload) => ({
    ok: true,
    durability: strategies.durabilitySnapshot(payload && payload.id),
  }));

  ipcMain.handle("hb:opsExport", async () => {
    const { filePaths, canceled } = await dialog.showOpenDialog({
      title: "选择运维导出目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (canceled || !filePaths || !filePaths[0]) {
      return { ok: false, canceled: true };
    }
    const result = await strategies.exportOpsPack(filePaths[0]);
    return result;
  });

  ipcMain.handle("hb:strategyExportFills", async (_e, payload) => {
    const id = payload && payload.id;
    const exported = strategies.exportFillsCsv(id);
    const fs = require("fs");
    const { filePath, canceled } = await dialog.showSaveDialog({
      title: "导出策略成交 CSV",
      defaultPath: exported.filename,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (canceled || !filePath) {
      return { ok: false, canceled: true, count: exported.count };
    }
    fs.writeFileSync(filePath, exported.csv, "utf8");
    return { ok: true, path: filePath, count: exported.count };
  });

  ipcMain.handle("hb:strategyAlerts", async (_e, payload) => {
    if (payload && payload.clear) {
      strategies.clearAlerts();
      return { ok: true, alerts: [] };
    }
    return {
      ok: true,
      alerts: strategies.listAlerts((payload && payload.limit) || 30),
    };
  });

  ipcMain.handle("hb:strategyPause", async (_e, id) => {
    const inst = await strategies.pause(id);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyResume", async (_e, id) => {
    const inst = await strategies.resume(id);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyCopy", async (_e, payload) => {
    const id = payload && payload.id;
    const inst = strategies.copy(id, payload && payload.name);
    return {
      ok: true,
      strategy: strategies.enrichWithPnl(inst),
      strategies: strategies.listWithPnl(),
    };
  });

  ipcMain.handle("hb:strategyTick", async (_e, payload) => {
    const id = payload && payload.id;
    const result = await strategies.tick(id, {
      mid: payload && payload.mid,
      force: Boolean(payload && payload.force),
      fullRound: Boolean(payload && payload.fullRound),
    });
    return {
      ok: true,
      ...result,
      inst: result.inst ? strategies.enrichWithPnl(result.inst) : result.inst,
      strategies: strategies.listWithPnl(),
      trades: db.listTrades(30),
    };
  });

  ipcMain.handle("hb:dexSwap", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    if (venue.venue_kind !== "dex") throw new Error("仅 DEX 场所支持链上兑换");
    const paper = getPaperState(db);
    if (paper.enabled) {
      throw new Error("模拟盘已开启：请用「模拟成交」，或先关闭模拟盘再链上兑换");
    }
    if (!(await gateway.ping())) {
      const started = await gateway.ensureStarted();
      if (!started.ok) throw new Error(started.error || "Gateway 离线");
    }
    const w = db.getMainWallet(venue.wallet_kind);
    if (!w) throw new Error("请先生成托管地址");
    if (!Number(w.gateway_bound || 0)) throw new Error("请先绑定 Gateway");

    const base = String((payload && payload.base) || venue.default_base).trim();
    const quote = String((payload && payload.quote) || venue.default_quote).trim();
    const side = String((payload && payload.side) || "SELL")
      .trim()
      .toUpperCase();
    const amount = Number((payload && payload.amount) || 0);
    if (!(amount > 0)) throw new Error("请填写有效数量");

    const { executeDexSwap } = require("../src/core/strategy/executor");
    const result = await executeDexSwap(gateway, venue, w, {
      base,
      quote,
      side,
      amount,
      slippagePct: Number((payload && payload.slippagePct) || 1),
    });
    db.addTrade({
      side,
      base_token: base,
      quote_token: quote,
      amount_in: String(amount),
      amount_out: "",
      tx_or_order: result.orderId,
      status: "live",
      detail: `[实盘][手动兑换][dex/${result.poolType}] ${JSON.stringify(result.raw).slice(0, 400)}`,
    });
    await pushBak("pc-dex-swap");
    return {
      ok: true,
      result,
      trades: db.listTrades(30),
    };
  });

  ipcMain.handle("hb:withdraw", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    if (venue.venue_kind !== "cex") {
      throw new Error("当前仅支持 CEX 白名单提现（Binance / OKX）");
    }
    const sec = store.getSecrets(venue.connector);
    if (!sec) throw new Error(`请先绑定 ${venue.label} API`);
    if (!sec.allowWithdraw) {
      throw new Error("绑定 API 时未勾选「允许提现」");
    }
    const wlId = Number(payload && payload.whitelistId);
    const amount = String((payload && payload.amount) || "").trim();
    if (!(Number(amount) > 0)) throw new Error("请填写有效提现金额");
    const rows = db.listWhitelist();
    const row = rows.find((r) => Number(r.id) === wlId);
    if (!row) throw new Error("白名单记录不存在");
    const asset = String((payload && payload.asset) || row.asset || "USDT")
      .trim()
      .toUpperCase();
    const network = String(
      (payload && payload.network) || row.network || ""
    ).trim();
    if (!row.address || String(row.address).length < 8) {
      throw new Error("白名单地址无效");
    }
    const client = await withCexClient(venue);
    const info = await client.testCredentials();
    if (!info.can_withdraw) {
      throw new Error(`${venue.label} API 无提现权限`);
    }
    const result = await client.withdraw({
      coin: asset,
      address: row.address,
      amount,
      network: network || undefined,
    });
    db.addTrade({
      side: "WITHDRAW",
      base_token: asset,
      quote_token: network || "",
      amount_in: amount,
      amount_out: "",
      tx_or_order: String(
        result.id || result.withdrawOrderId || result.wdId || ""
      ),
      status: "live",
      detail: `[实盘][提现][${venue.connector}] ${row.address} ${JSON.stringify(result).slice(0, 300)}`,
    });
    await pushBak(`pc-withdraw-${venue.connector}`);
    return { ok: true, result, trades: db.listTrades(30) };
  });

  ipcMain.handle("hb:ticker", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    const client = await withCexClient(venue);
    let symbol;
    if (payload && typeof payload === "object") {
      const base = String(payload.base || "BTC").trim();
      const quote = String(payload.quote || "USDT").trim();
      symbol = cexSymbol(venue.connector, base, quote);
    } else {
      symbol = String(payload || "").trim().toUpperCase();
      if (venue.connector === "okx" && symbol && !symbol.includes("-")) {
        // legacy BTCUSDT → try leave; prefer object payload from UI
        symbol = symbol;
      }
    }
    const price = await client.tickerPrice(symbol);
    return { ok: true, symbol: String(symbol).toUpperCase(), price };
  });

  ipcMain.handle("hb:trialOrder", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    if (venue.venue_kind !== "cex") {
      throw new Error("试单仅支持 CEX 场所");
    }
    const base = String((payload && payload.base) || "BTC").trim();
    const quote = String((payload && payload.quote) || "USDT").trim();
    const side = String((payload && payload.side) || "BUY")
      .trim()
      .toUpperCase();
    const amount = String((payload && payload.amount) || "").trim();
    if (!amount || Number(amount) <= 0) throw new Error("请填写有效数量");
    const client = await withCexClient(venue);
    const symbol = cexSymbol(venue.connector, base, quote);
    let result;
    if (side === "BUY") {
      result = await client.marketOrder({
        symbol,
        side: "BUY",
        quoteOrderQty: amount,
      });
    } else {
      result = await client.marketOrder({
        symbol,
        side: "SELL",
        quantity: amount,
      });
    }
    db.addTrade({
      side,
      base_token: base,
      quote_token: quote,
      amount_in: amount,
      amount_out: String(
        result.executedQty || result.cummulativeQuoteQty || ""
      ),
      tx_or_order: String(result.orderId || ""),
      status: "ok",
      detail: `[${venue.connector}] ${JSON.stringify(result).slice(0, 500)}`,
    });
    store.markOk(venue.connector, {
      last_order_at: new Date().toISOString(),
    });
    const bakResult = await pushBak(`pc-trial-order-${venue.connector}`);
    return {
      ok: true,
      orderId: result.orderId,
      symbol,
      side,
      executedQty: result.executedQty,
      cummulativeQuoteQty: result.cummulativeQuoteQty,
      status: result.status,
      bak: bakResult,
    };
  });

  function custodyBundle() {
    return {
      wallets: {
        evm: db.getMainWallet("evm"),
        solana: db.getMainWallet("solana"),
      },
      walletSlots: {
        evm: db.walletSlotSummary("evm"),
        solana: db.walletSlotSummary("solana"),
      },
    };
  }

  ipcMain.handle("hb:createWallet", async (_e, payload) => {
    const venue = getVenue(db.getVenueId());
    const requested = String((payload && payload.walletKind) || "")
      .trim()
      .toLowerCase();
    let walletKind = requested;
    if (walletKind !== "evm" && walletKind !== "solana") {
      if (venue.venue_kind === "cex") {
        throw new Error(`CEX 模式无需生成托管地址，请在 ${venue.label} 充值`);
      }
      walletKind = venue.wallet_kind === "solana" ? "solana" : "evm";
    }
    const gen =
      walletKind === "solana" ? generateSolWallet() : generateEvmWallet();
    const row = db.insertWallet({
      walletKind: gen.walletKind,
      address: gen.address,
      privkeyEnc: encryptText(cfg.custodyFernetKey, gen.privateKey),
    });
    await pushBak(`pc-create-wallet-${walletKind}`);
    return {
      ok: true,
      wallet: row,
      walletKind,
      ...custodyBundle(),
      venue,
    };
  });

  ipcMain.handle("hb:addWallet", async (_e, payload) => {
    const requested = String((payload && payload.walletKind) || "")
      .trim()
      .toLowerCase();
    const walletKind = requested === "solana" ? "solana" : "evm";
    const gen =
      walletKind === "solana" ? generateSolWallet() : generateEvmWallet();
    const summary = db.addWalletSlot({
      walletKind,
      address: gen.address,
      privkeyEnc: encryptText(cfg.custodyFernetKey, gen.privateKey),
    });
    await pushBak(`pc-add-wallet-${walletKind}`);
    return {
      ok: true,
      walletKind,
      new_address: gen.address,
      slot: summary,
      ...custodyBundle(),
    };
  });

  ipcMain.handle("hb:setMainWallet", async (_e, payload) => {
    const walletId = Number((payload && payload.walletId) || 0);
    if (!walletId) throw new Error("缺少 walletId");
    const result = db.setMainWallet(walletId);
    await pushBak(`pc-set-main-${result.wallet_kind || "wallet"}`);
    const venue = getVenue(db.getVenueId());
    return {
      ok: true,
      ...result,
      ...custodyBundle(),
      wallet:
        venue.wallet_kind === "cex"
          ? null
          : db.getMainWallet(venue.wallet_kind),
      need_rebind_gateway: true,
      message:
        "已切换主地址。请重新「绑定 Gateway」，交易将使用新主地址。",
    };
  });

  ipcMain.handle("hb:retireWallet", async (_e, payload) => {
    const walletId = Number((payload && payload.walletId) || 0);
    if (!walletId) throw new Error("缺少 walletId");
    const result = db.retireWalletSlot(walletId);
    await pushBak(`pc-retire-wallet-${result.wallet_kind || "wallet"}`);
    return {
      ok: true,
      ...result,
      ...custodyBundle(),
      message: `已停用过渡地址 ${String(result.retired_address || "").slice(0, 8)}…`,
    };
  });

  ipcMain.handle("hb:exportWalletKey", async (_e, payload) => {
    const walletId = Number((payload && payload.walletId) || 0);
    if (!walletId) throw new Error("缺少 walletId");
    const row = db.getWalletById(walletId);
    if (!row) throw new Error("地址不存在");
    const addr = String(row.address || "");
    if (String(row.status || "") === "retired") {
      throw new Error("已停用地址不可导出");
    }
    const { decryptText } = require("../src/core/fernet");
    let priv = decryptText(cfg.custodyFernetKey, row.privkey_enc);
    const kind = String(row.wallet_kind || "evm");
    if (kind === "evm" && priv && !priv.startsWith("0x")) {
      priv = "0x" + priv;
    }
    await pushBak(`pc-export-key-${kind}`);
    return {
      ok: true,
      walletId: row.id,
      walletKind: kind,
      address: addr,
      privateKey: priv,
      isMain: Number(row.is_main) === 1,
    };
  });

  ipcMain.handle("hb:bindGateway", async () => {
    const venue = getVenue(db.getVenueId());
    if (venue.venue_kind === "cex") throw new Error("CEX 模式无需绑定 Gateway");
    if (!(await gateway.ping())) {
      const started = await gateway.ensureStarted();
      if (!started.ok) throw new Error(started.error || "Gateway 离线");
    }
    const w = db.getMainWallet(venue.wallet_kind);
    if (!w) throw new Error("请先生成托管地址");
    const { decryptText } = require("../src/core/fernet");
    let priv = decryptText(cfg.custodyFernetKey, w.privkey_enc);
    if (venue.gateway_chain === "ethereum" && !priv.startsWith("0x")) {
      priv = "0x" + priv;
    }
    const result = await gateway.request("POST", "/wallet/add", {
      chain: venue.gateway_chain,
      privateKey: priv,
      setDefault: true,
    });
    try {
      await gateway.request("POST", "/wallet/setDefault", {
        chain: venue.gateway_chain,
        address: w.address,
      });
    } catch {
      /* optional */
    }
    db.setGatewayBound(venue.wallet_kind, true);
    await pushBak(`pc-bind-gateway-${venue.id}`);
    return {
      ok: true,
      result,
      wallet: db.getMainWallet(venue.wallet_kind),
      ...custodyBundle(),
    };
  });

  ipcMain.handle("hb:gatewayEnsure", async () => {
    const r = await gateway.ensureStarted();
    const online = await gateway.ping();
    return { ...r, online, status: gateway.status() };
  });

  ipcMain.handle("hb:pushBak", async (_e, note) => {
    return pushBak(note || "pc-manual");
  });

  ipcMain.handle("hb:listTrades", async () => ({
    ok: true,
    trades: db.listTrades(50),
  }));

  ipcMain.handle("hb:whitelistAdd", async (_e, payload) => {
    db.addWhitelist({
      label: payload && payload.label,
      asset: payload && payload.asset,
      network: payload && payload.network,
      address: String((payload && payload.address) || "").trim(),
    });
    await pushBak("pc-whitelist-add");
    return { ok: true, whitelist: db.listWhitelist() };
  });

  ipcMain.handle("hb:whitelistDelete", async (_e, id) => {
    db.deleteWhitelist(Number(id));
    await pushBak("pc-whitelist-del");
    return { ok: true, whitelist: db.listWhitelist() };
  });

  ipcMain.handle("hb:openExternal", async (_e, url) => {
    const u = String(url || "");
    if (!/^https?:\/\//i.test(u)) return { ok: false };
    await shell.openExternal(u);
    return { ok: true };
  });
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  try {
    Menu.setApplicationMenu(null);
    cfg = loadConfig(APP_ROOT);
    identity = loadOrCreateIdentity(app.getPath("userData"));
    store = new LocalStore(app.getPath("userData"));
    db = await new LocalDb(app.getPath("userData"), {
      fernetKey: cfg.custodyFernetKey,
    }).init();

    bak = new BakPusher({
      url: cfg.bakUrl,
      token: cfg.bakIngestToken,
      siteId: identity.site_id,
      siteHost: identity.site_host,
      getSnapshot: () => db.snapshotBytes(),
      intervalMs: cfg.bakHeartbeatMs,
    });
    bak.startHeartbeat();
    pushBak("pc-startup").catch(() => {});

    gateway = new GatewayManager({
      appRoot: APP_ROOT,
      resourcesPath: process.resourcesPath || APP_ROOT,
      userDataPath: app.getPath("userData"),
      passphrase: cfg.gatewayPassphrase,
      baseUrl: cfg.gatewayUrl,
    });
    // Non-blocking Gateway bring-up
    gateway.ensureStarted().catch(() => {});

    strategies = new StrategyEngine({
      db,
      getVenueId: () => db.getVenueId(),
      getVenue,
      addTrade: (row) => db.addTrade(row),
      getCexClient: async (venue) => withCexClient(venue),
      getBinanceClient: async () => withCexClient(getVenue("binance_spot")),
      getGateway: () => gateway,
      getDexWallet: (venue) => db.getMainWallet(venue.wallet_kind),
      intervalMs: 5000,
      liveIntervalMs: 30000,
    });
    // Resume timer if any instance left running; reconcile limit books after restart
    if (strategies.list().some((s) => s.status === "running")) {
      strategies.ensureTimer();
      strategies.reconcileAllRunning().catch(() => {});
    }
    strategies.ensureTelegramPoller();

    registerIpc();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  } catch (e) {
    dialog.showErrorBox(
      "Hummingbot PC 启动失败",
      String((e && e.stack) || e || "unknown error")
    );
    app.quit();
  }
});

app.on("window-all-closed", () => {
  if (bak) bak.stopHeartbeat();
  if (gateway) gateway.stop();
  if (strategies) strategies.dispose();
  if (process.platform !== "darwin") app.quit();
});
