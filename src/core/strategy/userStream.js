"use strict";

/**
 * Lightweight CEX fill push (Binance userDataStream).
 * OKX falls back to engine fast REST poll when WS unavailable.
 */

const WS_BINANCE = "wss://stream.binance.com:9443/ws";

function hasWebSocket() {
  return typeof WebSocket !== "undefined";
}

class BinanceFillStream {
  /**
   * @param {{
   *   client: any,
   *   onEvent: (ev: object) => void,
   *   onStatus?: (s: {ok:boolean, detail?:string}) => void,
   * }} opts
   */
  constructor(opts) {
    this.client = opts.client;
    this.onEvent = opts.onEvent;
    this.onStatus = opts.onStatus || (() => {});
    this.listenKey = "";
    /** @type {WebSocket|null} */
    this._ws = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this._keepTimer = null;
    this._stopped = true;
    this._retries = 0;
  }

  async start() {
    if (!hasWebSocket()) {
      this.onStatus({ ok: false, detail: "无 WebSocket，改用 REST 快轮询" });
      return false;
    }
    this._stopped = false;
    try {
      this.listenKey = await this.client.createListenKey();
      if (!this.listenKey) throw new Error("空 listenKey");
      this._connect();
      this._keepTimer = setInterval(() => {
        this.client.keepAliveListenKey(this.listenKey).catch(() => {});
      }, 25 * 60 * 1000);
      if (this._keepTimer.unref) this._keepTimer.unref();
      this.onStatus({ ok: true, detail: "Binance 成交推送已连接" });
      return true;
    } catch (e) {
      this.onStatus({
        ok: false,
        detail: `成交推送启动失败：${e.message || e}`,
      });
      return false;
    }
  }

  _connect() {
    if (this._stopped || !this.listenKey) return;
    const url = `${WS_BINANCE}/${this.listenKey}`;
    const ws = new WebSocket(url);
    this._ws = ws;
    ws.onmessage = (msg) => {
      try {
        const data = JSON.parse(String(msg.data || ""));
        this.onEvent(data);
      } catch {
        /* ignore */
      }
    };
    ws.onopen = () => {
      this._retries = 0;
      this.onStatus({ ok: true, detail: "Binance user stream online" });
    };
    ws.onerror = () => {
      this.onStatus({ ok: false, detail: "Binance user stream error" });
    };
    ws.onclose = () => {
      this._ws = null;
      if (this._stopped) return;
      this._retries += 1;
      const delay = Math.min(30000, 1500 * this._retries);
      this.onStatus({
        ok: false,
        detail: `成交推送断开，${Math.round(delay / 1000)}s 后重连`,
      });
      setTimeout(() => this._connect(), delay);
    };
  }

  stop() {
    this._stopped = true;
    if (this._keepTimer) {
      clearInterval(this._keepTimer);
      this._keepTimer = null;
    }
    try {
      if (this._ws) this._ws.close();
    } catch {
      /* ignore */
    }
    this._ws = null;
    if (this.listenKey && this.client.closeListenKey) {
      this.client.closeListenKey(this.listenKey).catch(() => {});
    }
    this.listenKey = "";
  }
}

/**
 * Normalize Binance executionReport → fill delta hint.
 */
function parseBinanceExecutionReport(ev) {
  if (!ev || ev.e !== "executionReport") return null;
  const orderId = String(ev.i || "");
  const symbol = String(ev.s || "");
  const side = String(ev.S || "").toUpperCase();
  const status = String(ev.X || ev.x || "").toUpperCase();
  const lastQty = Number(ev.l || 0);
  const cumQty = Number(ev.z || 0);
  const lastPx = Number(ev.L || ev.p || 0);
  const avgPx = Number(ev.Z || 0) && cumQty > 0 ? Number(ev.Z) / cumQty : lastPx;
  if (!(lastQty > 0) && status !== "FILLED" && status !== "CANCELED") {
    return null;
  }
  return {
    connector: "binance",
    orderId,
    symbol,
    side,
    status,
    lastQty,
    cumQty,
    price: lastPx || avgPx,
    feeQuote: 0,
    raw: ev,
  };
}

module.exports = {
  BinanceFillStream,
  parseBinanceExecutionReport,
  hasWebSocket,
};
