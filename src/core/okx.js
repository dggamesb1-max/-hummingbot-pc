"use strict";

const crypto = require("crypto");

const DEFAULT_BASE = "https://www.okx.com";

function baseUrl() {
  return (process.env.OKX_API_URL || DEFAULT_BASE).replace(/\/$/, "");
}

/**
 * @param {string} baseToken
 * @param {string} quoteToken
 */
function okxSymbol(baseToken, quoteToken) {
  return `${String(baseToken).trim().toUpperCase()}-${String(quoteToken)
    .trim()
    .toUpperCase()}`;
}

class OkxClient {
  /**
   * @param {string} apiKey
   * @param {string} apiSecret
   * @param {string} passphrase
   */
  constructor(apiKey, apiSecret, passphrase) {
    this.apiKey = String(apiKey || "").trim();
    this.apiSecret = String(apiSecret || "").trim();
    this.passphrase = String(passphrase || "").trim();
    if (!this.apiKey || !this.apiSecret || !this.passphrase) {
      throw new Error("缺少 OKX API Key / Secret / Passphrase");
    }
  }

  /**
   * @param {string} timestamp
   * @param {string} method
   * @param {string} requestPath
   * @param {string} body
   */
  _sign(timestamp, method, requestPath, body) {
    const prehash = `${timestamp}${method.toUpperCase()}${requestPath}${body || ""}`;
    return crypto
      .createHmac("sha256", this.apiSecret)
      .update(prehash)
      .digest("base64");
  }

  _ts() {
    return new Date().toISOString();
  }

  /**
   * @param {string} method
   * @param {string} path  e.g. /api/v5/account/balance or with ?query
   * @param {{ body?: object|null, signed?: boolean }} [opts]
   */
  async _request(method, path, opts = {}) {
    const m = String(method || "GET").toUpperCase();
    const bodyObj = opts.body || null;
    const body =
      bodyObj && (m === "POST" || m === "PUT")
        ? JSON.stringify(bodyObj)
        : "";
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (opts.signed !== false) {
      const ts = this._ts();
      headers["OK-ACCESS-KEY"] = this.apiKey;
      headers["OK-ACCESS-TIMESTAMP"] = ts;
      headers["OK-ACCESS-PASSPHRASE"] = this.passphrase;
      headers["OK-ACCESS-SIGN"] = this._sign(ts, m, path, body);
    }
    const url = `${baseUrl()}${path}`;
    const r = await fetch(url, {
      method: m,
      headers,
      body: body || undefined,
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
        data && typeof data === "object"
          ? data.msg || data.error_message || JSON.stringify(data)
          : String(data);
      throw new Error(`OKX ${r.status}: ${msg}`);
    }
    if (data && String(data.code) !== "0" && data.code != null) {
      throw new Error(`OKX ${data.code}: ${data.msg || "error"}`);
    }
    return data;
  }

  async ping() {
    try {
      await this._request("GET", "/api/v5/public/time", { signed: false });
      return true;
    } catch {
      return false;
    }
  }

  async testCredentials() {
    const cfg = await this._request("GET", "/api/v5/account/config");
    const row = (cfg.data && cfg.data[0]) || {};
    const perm = String(row.perm || "").toLowerCase();
    const canTrade = perm.includes("trade");
    const canWithdraw = perm.includes("withdraw");
    // also hit balance to prove funding/trading access
    await this._request("GET", "/api/v5/account/balance");
    return {
      ok: true,
      // empty perm: treat as trade-capable after balance succeeded
      can_trade: !perm || canTrade,
      can_withdraw: canWithdraw,
      can_deposit: true,
      account_type: String(row.acctLv || row.uid || "okx"),
      perm: row.perm || "",
    };
  }

  /**
   * @param {string[]|null} [assets]
   * @returns {Promise<Record<string, string>>}
   */
  async balances(assets = null) {
    const data = await this._request("GET", "/api/v5/account/balance");
    const want =
      assets && assets.length
        ? new Set(assets.map((a) => String(a).toUpperCase()))
        : null;
    /** @type {Record<string, string>} */
    const out = {};
    const details =
      (data.data && data.data[0] && data.data[0].details) || [];
    for (const bal of details) {
      const asset = String(bal.ccy || "").toUpperCase();
      if (!asset) continue;
      if (want && !want.has(asset)) continue;
      const total =
        Number(bal.eq != null ? bal.eq : bal.cashBal || 0) ||
        Number(bal.availBal || 0) + Number(bal.frozenBal || 0);
      if (want || total > 0) {
        let s = total.toFixed(10).replace(/\.?0+$/, "");
        out[asset] = s || "0";
      }
    }
    return out;
  }

  /**
   * Available (free) balances for pre-order / flatten.
   * @param {string[]|null} [assets]
   * @returns {Promise<Record<string, number>>}
   */
  async freeBalances(assets = null) {
    const data = await this._request("GET", "/api/v5/account/balance");
    const want =
      assets && assets.length
        ? new Set(assets.map((a) => String(a).toUpperCase()))
        : null;
    /** @type {Record<string, number>} */
    const out = {};
    const details =
      (data.data && data.data[0] && data.data[0].details) || [];
    for (const bal of details) {
      const asset = String(bal.ccy || "").toUpperCase();
      if (!asset) continue;
      if (want && !want.has(asset)) continue;
      const free = Number(bal.availBal != null ? bal.availBal : bal.cashBal || 0);
      if (want || free > 0) out[asset] = free;
    }
    return out;
  }

  /**
   * @param {string} symbol  BTC-USDT or BTCUSDT
   */
  async tickerPrice(symbol) {
    let instId = String(symbol || "").trim().toUpperCase();
    if (instId && !instId.includes("-") && instId.length >= 6) {
      // best-effort: leave as-is if already dashed; callers should pass okxSymbol
      instId = instId;
    }
    const path = `/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`;
    const data = await this._request("GET", path, { signed: false });
    const row = (data.data && data.data[0]) || {};
    return Number(row.last || row.askPx || row.bidPx || 0);
  }

  /**
   * @param {string} instId
   * @param {string} ordId
   */
  /**
   * @param {string|{ symbol:string,orderId:string}} instIdOrOpts
   * @param {string} [ordId]
   */
  async getOrder(instIdOrOpts, ordId) {
    let instId;
    let id;
    if (instIdOrOpts && typeof instIdOrOpts === "object") {
      instId = String(instIdOrOpts.symbol || "").trim().toUpperCase();
      id = String(instIdOrOpts.orderId || "");
      if (instId && !instId.includes("-") && instId.length > 3) {
        // allow BTCUSDT-shaped; prefer already BASE-QUOTE
        /* keep as-is if caller passed okx symbol */
      }
    } else {
      instId = String(instIdOrOpts || "").trim().toUpperCase();
      id = String(ordId || "");
    }
    if (!instId.includes("-")) {
      // best-effort: cannot split reliably; require dash form from cexSymbol/okx
      throw new Error("OKX getOrder 需要 BASE-QUOTE symbol");
    }
    const path = `/api/v5/trade/order?instId=${encodeURIComponent(
      instId
    )}&ordId=${encodeURIComponent(id)}`;
    const data = await this._request("GET", path);
    const row = (data.data && data.data[0]) || {};
    return {
      ...row,
      status: String(row.state || "").toUpperCase(),
      executedQty: String(row.accFillSz || "0"),
      cummulativeQuoteQty:
        row.accFillSz && row.avgPx
          ? String(Number(row.accFillSz) * Number(row.avgPx))
          : "0",
      avgPx: row.avgPx,
      orderId: String(row.ordId || id),
    };
  }

  /**
   * Spot market order. Returns Binance-compatible shape for executor.
   * @param {{ symbol: string, side: string, quantity?: string, quoteOrderQty?: string }} opts
   */
  async marketOrder(opts) {
    const sideU = String(opts.side || "")
      .trim()
      .toUpperCase();
    if (sideU !== "BUY" && sideU !== "SELL") {
      throw new Error("side 仅支持 BUY/SELL");
    }
    let instId = String(opts.symbol || "").trim().toUpperCase();
    if (!instId.includes("-")) {
      throw new Error("OKX symbol 须为 BASE-QUOTE，如 BTC-USDT");
    }
    /** @type {Record<string, string>} */
    const body = {
      instId,
      tdMode: "cash",
      side: sideU.toLowerCase(),
      ordType: "market",
    };
    if (sideU === "BUY" && opts.quoteOrderQty) {
      body.sz = String(opts.quoteOrderQty);
      body.tgtCcy = "quote_ccy";
    } else if (opts.quantity) {
      body.sz = String(opts.quantity);
      if (sideU === "BUY") body.tgtCcy = "base_ccy";
    } else if (opts.quoteOrderQty) {
      body.sz = String(opts.quoteOrderQty);
      body.tgtCcy = "quote_ccy";
    } else {
      throw new Error("需要 quantity 或 quoteOrderQty");
    }
    const placed = await this._request("POST", "/api/v5/trade/order", {
      body,
    });
    const row = (placed.data && placed.data[0]) || {};
    if (row.sCode && String(row.sCode) !== "0") {
      throw new Error(`OKX 下单失败: ${row.sMsg || row.sCode}`);
    }
    const ordId = String(row.ordId || "");
    let detail = {};
    if (ordId) {
      try {
        await new Promise((r) => setTimeout(r, 400));
        detail = await this.getOrder(instId, ordId);
      } catch {
        detail = {};
      }
    }
    const filledBase = String(detail.accFillSz || "");
    const avgPx = Number(detail.avgPx || 0);
    const cumQuote =
      filledBase && avgPx > 0
        ? String(avgPx * Number(filledBase))
        : opts.quoteOrderQty
          ? String(opts.quoteOrderQty)
          : "";
    return {
      orderId: ordId,
      executedQty: filledBase || (opts.quantity ? String(opts.quantity) : ""),
      cummulativeQuoteQty: cumQuote,
      status: String(detail.state || "ok"),
      raw: { placed, detail },
    };
  }

  /**
   * Spot limit order. Returns Binance-compatible shape.
   * @param {{ symbol: string, side: string, quantity: string, price: string|number }} opts
   */
  async limitOrder(opts) {
    const sideU = String(opts.side || "")
      .trim()
      .toUpperCase();
    if (sideU !== "BUY" && sideU !== "SELL") {
      throw new Error("side 仅支持 BUY/SELL");
    }
    let instId = String(opts.symbol || "").trim().toUpperCase();
    if (!instId.includes("-")) {
      throw new Error("OKX symbol 须为 BASE-QUOTE，如 BTC-USDT");
    }
    const body = {
      instId,
      tdMode: "cash",
      side: sideU.toLowerCase(),
      ordType: "limit",
      px: String(opts.price),
      sz: String(opts.quantity),
    };
    const placed = await this._request("POST", "/api/v5/trade/order", {
      body,
    });
    const row = (placed.data && placed.data[0]) || {};
    if (row.sCode && String(row.sCode) !== "0") {
      throw new Error(`OKX 限价单失败: ${row.sMsg || row.sCode}`);
    }
    return {
      orderId: String(row.ordId || ""),
      executedQty: "0",
      cummulativeQuoteQty: "0",
      status: "NEW",
      raw: placed,
    };
  }

  /**
   * @param {{ symbol: string, orderId: string|number }} opts
   */
  async cancelOrder(opts) {
    let instId = String(opts.symbol || "").trim().toUpperCase();
    const body = {
      instId,
      ordId: String(opts.orderId),
    };
    const data = await this._request("POST", "/api/v5/trade/cancel-order", {
      body,
    });
    const row = (data.data && data.data[0]) || {};
    if (row.sCode && String(row.sCode) !== "0") {
      throw new Error(`OKX 撤单失败: ${row.sMsg || row.sCode}`);
    }
    return { orderId: String(opts.orderId), status: "CANCELED", raw: data };
  }

  /**
   * Public instrument filters. symbol = BASE-QUOTE.
   * @param {string} symbol
   */
  async getInstrument(symbol) {
    const instId = String(symbol || "").trim().toUpperCase();
    const path = `/api/v5/public/instruments?instType=SPOT&instId=${encodeURIComponent(instId)}`;
    const data = await this._request("GET", path, { signed: false });
    return (data.data && data.data[0]) || null;
  }

  /**
   * @param {string} [symbol]
   */
  async openOrders(symbol) {
    let path = "/api/v5/trade/orders-pending?instType=SPOT";
    if (symbol) {
      path += `&instId=${encodeURIComponent(String(symbol).toUpperCase())}`;
    }
    const data = await this._request("GET", path);
    const rows = Array.isArray(data.data) ? data.data : [];
    return rows.map((r) => ({
      orderId: String(r.ordId || ""),
      symbol: String(r.instId || "").replace(/-/g, ""),
      side: String(r.side || "").toUpperCase(),
      price: String(r.px || ""),
      origQty: String(r.sz || ""),
      executedQty: String(r.accFillSz || "0"),
      status: String(r.state || ""),
      raw: r,
    }));
  }

  /**
   * @param {{ coin: string, address: string, amount: string|number, network?: string, addressTag?: string }} opts
   */
  async withdraw(opts) {
    const ccy = String(opts.coin || "").trim().toUpperCase();
    const toAddr = String(opts.address || "").trim();
    const amt = String(opts.amount || "").trim();
    if (!ccy || !toAddr || !(Number(amt) > 0)) {
      throw new Error("提现参数无效（coin/address/amount）");
    }
    /** @type {Record<string, string>} */
    const body = {
      ccy,
      amt,
      dest: "4", // on-chain
      toAddr,
    };
    if (opts.network) {
      // OKX chain e.g. USDT-ERC20 / ETH-ERC20
      const net = String(opts.network).trim();
      body.chain = net.includes("-") ? net : `${ccy}-${net}`;
    }
    if (opts.addressTag) body.areaCode = String(opts.addressTag).trim();
    const data = await this._request("POST", "/api/v5/asset/withdrawal", {
      body,
    });
    const row = (data.data && data.data[0]) || {};
    return {
      id: String(row.wdId || row.clientId || ""),
      wdId: row.wdId,
      raw: data,
    };
  }
}

/**
 * @param {string} apiKey
 * @param {string} apiSecret
 * @param {string} passphrase
 */
async function clientFromSecrets(apiKey, apiSecret, passphrase) {
  const c = new OkxClient(apiKey, apiSecret, passphrase);
  const ok = await c.ping();
  if (!ok) throw new Error("无法连接 OKX API");
  return c;
}

module.exports = {
  OkxClient,
  clientFromSecrets,
  okxSymbol,
  DEFAULT_BASE,
};
