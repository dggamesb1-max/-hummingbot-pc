"use strict";

/**
 * Round down to step (exchange LOT_SIZE / PRICE_FILTER style).
 */
function floorToStep(value, step) {
  const v = Number(value);
  const s = Number(step);
  if (!(v > 0)) return 0;
  if (!(s > 0)) return v;
  const precision = Math.max(0, Math.min(12, decimalPlaces(s)));
  const n = Math.floor(v / s + 1e-12) * s;
  return Number(n.toFixed(precision));
}

function decimalPlaces(step) {
  const s = String(step);
  if (s.includes("e-") || s.includes("E-")) {
    const m = /e-(\d+)/i.exec(s);
    return m ? Number(m[1]) : 8;
  }
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

/**
 * Normalize Binance exchangeInfo filters for one symbol.
 */
function parseBinanceFilters(symbolInfo) {
  const filters = Array.isArray(symbolInfo && symbolInfo.filters)
    ? symbolInfo.filters
    : [];
  let tickSize = 0.01;
  let stepSize = 0.0001;
  let minQty = 0;
  let minNotional = 0;
  for (const f of filters) {
    const t = String(f.filterType || "");
    if (t === "PRICE_FILTER") tickSize = Number(f.tickSize) || tickSize;
    if (t === "LOT_SIZE") {
      stepSize = Number(f.stepSize) || stepSize;
      minQty = Number(f.minQty) || minQty;
    }
    if (t === "MIN_NOTIONAL" || t === "NOTIONAL") {
      minNotional = Number(f.minNotional || f.notional) || minNotional;
    }
  }
  return {
    symbol: String(symbolInfo.symbol || ""),
    tickSize,
    stepSize,
    minQty,
    minNotional,
    source: "binance",
  };
}

/**
 * Normalize OKX spot instrument row.
 */
function parseOkxFilters(inst) {
  const tickSize = Number(inst.tickSz) || 0.01;
  const stepSize = Number(inst.lotSz) || 0.0001;
  const minQty = Number(inst.minSz) || stepSize;
  // OKX often uses minSz only; approximate min notional as minSz * rough px later
  return {
    symbol: String(inst.instId || ""),
    tickSize,
    stepSize,
    minQty,
    minNotional: 0,
    source: "okx",
  };
}

/**
 * @param {{ tickSize:number, stepSize:number, minQty:number, minNotional:number }} filters
 * @param {{ price:number, amount:number }} order
 */
function applyFilters(filters, order) {
  const f = filters || {
    tickSize: 0.01,
    stepSize: 0.0001,
    minQty: 0,
    minNotional: 0,
  };
  const price = floorToStep(order.price, f.tickSize);
  const amount = floorToStep(order.amount, f.stepSize);
  const notional = price * amount;
  const reasons = [];
  if (!(price > 0)) reasons.push("价格舍入后无效");
  if (!(amount > 0)) reasons.push("数量舍入后无效");
  if (f.minQty > 0 && amount + 1e-12 < f.minQty) {
    reasons.push(`数量低于最小 ${f.minQty}`);
  }
  if (f.minNotional > 0 && notional + 1e-12 < f.minNotional) {
    reasons.push(`名义低于最小 ${f.minNotional}`);
  }
  return {
    ok: reasons.length === 0,
    price,
    amount,
    notional,
    reasons,
    filters: f,
  };
}

/** In-memory TTL cache */
const _cache = new Map();

async function getCexFilters(client, connector, symbol) {
  const key = `${connector}:${symbol}`;
  const hit = _cache.get(key);
  if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit.filters;

  let filters;
  if (String(connector).toLowerCase() === "okx") {
    if (typeof client.getInstrument !== "function") {
      filters = {
        symbol,
        tickSize: 0.01,
        stepSize: 0.0001,
        minQty: 0,
        minNotional: 0,
        source: "default",
      };
    } else {
      const row = await client.getInstrument(symbol);
      filters = parseOkxFilters(row || {});
    }
  } else if (typeof client.getSymbolFilters === "function") {
    filters = await client.getSymbolFilters(symbol);
  } else {
    filters = {
      symbol,
      tickSize: 0.01,
      stepSize: 0.0001,
      minQty: 0,
      minNotional: 5,
      source: "default",
    };
  }
  _cache.set(key, { ts: Date.now(), filters });
  return filters;
}

module.exports = {
  floorToStep,
  decimalPlaces,
  parseBinanceFilters,
  parseOkxFilters,
  applyFilters,
  getCexFilters,
};
