"use strict";

const crypto = require("crypto");
const { URLSearchParams } = require("url");

const DEFAULT_BASE = "https://api.binance.com";

function baseUrl() {
  return (process.env.BINANCE_API_URL || DEFAULT_BASE).replace(/\/$/, "");
}

class BinanceClient {
  /**
   * @param {string} apiKey
   * @param {string} apiSecret
   */
  constructor(apiKey, apiSecret) {
    this.apiKey = String(apiKey || "").trim();
    this.apiSecret = String(apiSecret || "").trim();
    if (!this.apiKey || !this.apiSecret) {
      throw new Error("缺少 Binance API Key / Secret");
    }
    /** @type {number} */
    this._timeOffsetMs = 0;
  }

  /**
   * @param {Record<string, string|number|boolean>} params
   */
  _sign(params) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      query.append(k, String(v));
    }
    const qs = query.toString();
    return crypto
      .createHmac("sha256", this.apiSecret)
      .update(qs)
      .digest("hex");
  }

  _ts() {
    return Date.now() + Number(this._timeOffsetMs || 0);
  }

  async syncTime() {
    const r = await fetch(`${baseUrl()}/api/v3/time`, {
      method: "GET",
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) {
      throw new Error(`Binance time sync failed: ${r.status}`);
    }
    const data = await r.json();
    const server = Number(data.serverTime || 0);
    this._timeOffsetMs = server - Date.now();
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ params?: Record<string, any>, signed?: boolean }} [opts]
   */
  async _request(method, path, opts = {}) {
    const params = { ...(opts.params || {}) };
    const headers = { "X-MBX-APIKEY": this.apiKey };
    if (opts.signed) {
      params.timestamp = this._ts();
      params.recvWindow = 10000;
      params.signature = this._sign(params);
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      qs.append(k, String(v));
    }
    const url = `${baseUrl()}${path}${qs.toString() ? `?${qs}` : ""}`;
    const r = await fetch(url, {
      method,
      headers,
      signal: AbortSignal.timeout(30000),
    });
    let data;
    try {
      data = await r.json();
    } catch {
      data = { raw: await r.text() };
    }
    if (r.status >= 400) {
      const msg =
        data && typeof data === "object" && data.msg != null
          ? data.msg
          : String(data);
      throw new Error(`Binance ${r.status}: ${msg}`);
    }
    return data;
  }

  async ping() {
    try {
      await this._request("GET", "/api/v3/ping");
      return true;
    } catch {
      return false;
    }
  }

  async testCredentials() {
    await this.syncTime();
    const acct = await this._request("GET", "/api/v3/account", { signed: true });
    return {
      ok: true,
      can_trade: Boolean(acct.canTrade),
      can_withdraw: Boolean(acct.canWithdraw),
      can_deposit: Boolean(acct.canDeposit),
      account_type: acct.accountType,
    };
  }

  /**
   * @param {string[]|null} [assets]
   * @returns {Promise<Record<string, string>>}
   */
  async balances(assets = null) {
    await this.syncTime();
    const acct = await this._request("GET", "/api/v3/account", { signed: true });
    const want =
      assets && assets.length
        ? new Set(assets.map((a) => String(a).toUpperCase()))
        : null;
    /** @type {Record<string, string>} */
    const out = {};
    for (const bal of acct.balances || []) {
      const asset = String(bal.asset || "").toUpperCase();
      if (want && !want.has(asset)) continue;
      const free = Number(bal.free || 0);
      const locked = Number(bal.locked || 0);
      const total = free + locked;
      if (want || total > 0) {
        let s = total.toFixed(10).replace(/\.?0+$/, "");
        out[asset] = s || "0";
      }
    }
    return out;
  }

  /**
   * Free (available) balances — preferred for pre-order / flatten checks.
   * @param {string[]|null} [assets]
   * @returns {Promise<Record<string, number>>}
   */
  async freeBalances(assets = null) {
    await this.syncTime();
    const acct = await this._request("GET", "/api/v3/account", { signed: true });
    const want =
      assets && assets.length
        ? new Set(assets.map((a) => String(a).toUpperCase()))
        : null;
    /** @type {Record<string, number>} */
    const out = {};
    for (const bal of acct.balances || []) {
      const asset = String(bal.asset || "").toUpperCase();
      if (want && !want.has(asset)) continue;
      const free = Number(bal.free || 0);
      if (want || free > 0) out[asset] = free;
    }
    return out;
  }

  /** Create user-data listenKey (API key header only). */
  async createListenKey() {
    const url = `${baseUrl()}/api/v3/userDataStream`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "X-MBX-APIKEY": this.apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      throw new Error(`Binance listenKey 失败: ${r.status} ${t.slice(0, 120)}`);
    }
    const data = await r.json();
    return String(data.listenKey || "");
  }

  async keepAliveListenKey(listenKey) {
    const key = String(listenKey || "");
    if (!key) return;
    const qs = new URLSearchParams({ listenKey: key }).toString();
    const r = await fetch(`${baseUrl()}/api/v3/userDataStream?${qs}`, {
      method: "PUT",
      headers: { "X-MBX-APIKEY": this.apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`Binance listenKey 续期失败: ${r.status}`);
  }

  async closeListenKey(listenKey) {
    const key = String(listenKey || "");
    if (!key) return;
    const qs = new URLSearchParams({ listenKey: key }).toString();
    await fetch(`${baseUrl()}/api/v3/userDataStream?${qs}`, {
      method: "DELETE",
      headers: { "X-MBX-APIKEY": this.apiKey },
      signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }

  /**
   * @param {string} symbol
   */
  async tickerPrice(symbol) {
    const data = await this._request("GET", "/api/v3/ticker/price", {
      params: { symbol: String(symbol).toUpperCase() },
    });
    return Number(data.price || 0);
  }

  /**
   * @param {{ symbol: string, side: string, quantity?: string, quoteOrderQty?: string }} opts
   */
  async marketOrder(opts) {
    await this.syncTime();
    const sideU = String(opts.side || "")
      .trim()
      .toUpperCase();
    if (sideU !== "BUY" && sideU !== "SELL") {
      throw new Error("side 仅支持 BUY/SELL");
    }
    /** @type {Record<string, string>} */
    const params = {
      symbol: String(opts.symbol).toUpperCase(),
      side: sideU,
      type: "MARKET",
      newOrderRespType: "FULL",
    };
    if (opts.quoteOrderQty) {
      params.quoteOrderQty = String(opts.quoteOrderQty);
    } else if (opts.quantity) {
      params.quantity = String(opts.quantity);
    } else {
      throw new Error("需要 quantity 或 quoteOrderQty");
    }
    return this._request("POST", "/api/v3/order", { params, signed: true });
  }

  /**
   * @param {{ symbol: string, side: string, quantity: string, price: string|number, timeInForce?: string }} opts
   */
  async limitOrder(opts) {
    await this.syncTime();
    const sideU = String(opts.side || "")
      .trim()
      .toUpperCase();
    if (sideU !== "BUY" && sideU !== "SELL") {
      throw new Error("side 仅支持 BUY/SELL");
    }
    const params = {
      symbol: String(opts.symbol).toUpperCase(),
      side: sideU,
      type: "LIMIT",
      timeInForce: String(opts.timeInForce || "GTC"),
      quantity: String(opts.quantity),
      price: String(opts.price),
      newOrderRespType: "RESULT",
    };
    return this._request("POST", "/api/v3/order", { params, signed: true });
  }

  /**
   * @param {{ symbol: string, orderId: string|number }} opts
   */
  async cancelOrder(opts) {
    await this.syncTime();
    return this._request("DELETE", "/api/v3/order", {
      params: {
        symbol: String(opts.symbol).toUpperCase(),
        orderId: String(opts.orderId),
      },
      signed: true,
    });
  }

  /**
   * @param {string} [symbol]
   */
  async openOrders(symbol) {
    await this.syncTime();
    const params = {};
    if (symbol) params.symbol = String(symbol).toUpperCase();
    const rows = await this._request("GET", "/api/v3/openOrders", {
      params,
      signed: true,
    });
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * @param {{ symbol: string, orderId: string|number }} opts
   */
  async getOrder(opts) {
    await this.syncTime();
    return this._request("GET", "/api/v3/order", {
      params: {
        symbol: String(opts.symbol).toUpperCase(),
        orderId: String(opts.orderId),
      },
      signed: true,
    });
  }

  /**
   * Public exchangeInfo filters for one symbol (cached by caller).
   * @param {string} symbol
   */
  async getSymbolFilters(symbol) {
    const sym = String(symbol || "").toUpperCase();
    const data = await this._request("GET", "/api/v3/exchangeInfo", {
      params: { symbol: sym },
      signed: false,
    });
    const info = Array.isArray(data.symbols) ? data.symbols[0] : null;
    if (!info) throw new Error(`未找到交易对 filters: ${sym}`);
    const { parseBinanceFilters } = require("./strategy/filters");
    return parseBinanceFilters(info);
  }

  /**
   * Public klines (no key). interval e.g. 1h, limit default 168.
   * @param {{ symbol: string, interval?: string, limit?: number }} opts
   */
  async klines(opts) {
    const symbol = String(opts.symbol || "").toUpperCase();
    const interval = String(opts.interval || "1h");
    const limit = Math.min(1000, Math.max(10, Number(opts.limit) || 168));
    const qs = new URLSearchParams({
      symbol,
      interval,
      limit: String(limit),
    });
    const r = await fetch(`${baseUrl()}/api/v3/klines?${qs}`, {
      method: "GET",
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`Binance klines failed: ${r.status}`);
    const rows = await r.json();
    return (Array.isArray(rows) ? rows : []).map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));
  }

  /**
   * Withdraw to an address (requires API key with withdraw enabled).
   * @param {{ coin: string, address: string, amount: string|number, network?: string, addressTag?: string }} opts
   */
  async withdraw(opts) {
    await this.syncTime();
    const coin = String(opts.coin || "").trim().toUpperCase();
    const address = String(opts.address || "").trim();
    const amount = String(opts.amount || "").trim();
    if (!coin || !address || !(Number(amount) > 0)) {
      throw new Error("提现参数无效（coin/address/amount）");
    }
    /** @type {Record<string, string>} */
    const params = { coin, address, amount };
    if (opts.network) params.network = String(opts.network).trim();
    if (opts.addressTag) params.addressTag = String(opts.addressTag).trim();
    return this._request("POST", "/sapi/v1/capital/withdraw/apply", {
      params,
      signed: true,
    });
  }
}

/**
 * @param {string} apiKey
 * @param {string} apiSecret
 */
async function clientFromSecrets(apiKey, apiSecret) {
  const c = new BinanceClient(apiKey, apiSecret);
  await c.syncTime();
  return c;
}

/**
 * @param {string} baseToken
 * @param {string} quoteToken
 */
function binanceSymbol(baseToken, quoteToken) {
  return `${String(baseToken).trim().toUpperCase()}${String(quoteToken)
    .trim()
    .toUpperCase()}`;
}

module.exports = {
  BinanceClient,
  clientFromSecrets,
  binanceSymbol,
  DEFAULT_BASE,
};
