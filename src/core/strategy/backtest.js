"use strict";

const { gridPrices } = require("../paper");
const { assessGridFees } = require("./fees");

/**
 * Simple close-cross grid backtest with equity curve + max drawdown.
 */
function backtestGrid(opts) {
  const lo = Number(opts.lower);
  const hi = Number(opts.upper);
  const grids = Math.max(1, Math.floor(Number(opts.grids) || 1));
  const amt = Number(opts.amountPerGrid);
  const feeBps = Number(opts.feeBps);
  const fee = (Number.isFinite(feeBps) ? feeBps : 10) / 10000;
  const candles = Array.isArray(opts.candles) ? opts.candles : [];
  if (!(hi > lo) || !(amt > 0) || candles.length < 2) {
    throw new Error("回测参数无效（区间/数量/至少2根K线）");
  }

  const levels = gridPrices(lo, hi, grids);
  let basePos = 0;
  let quoteSpent = 0;
  let quoteRecv = 0;
  let feesPaid = 0;
  let fills = 0;
  let cycles = 0;
  let openBuys = 0;

  let peakEquity = 0;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let minEquity = Infinity;

  function markEquity(px) {
    const eq = quoteRecv - quoteSpent + basePos * px;
    if (eq > peakEquity) peakEquity = eq;
    const dd = peakEquity - eq;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
      const denom = Math.max(Math.abs(peakEquity), quoteSpent, Math.abs(eq), 1e-9);
      maxDrawdownPct = (dd / denom) * 100;
    }
    if (eq < minEquity) minEquity = eq;
    return eq;
  }

  // seed peak at flat zero
  peakEquity = 0;
  markEquity(Number(candles[0].close) || (lo + hi) / 2);

  let prev = Number(candles[0].close);
  for (let i = 1; i < candles.length; i++) {
    const cur = Number(candles[i].close);
    if (!(prev > 0) || !(cur > 0)) {
      prev = cur || prev;
      continue;
    }
    for (const px of levels) {
      if (prev > px && cur <= px) {
        const notional = amt * px;
        const feeQ = notional * fee;
        quoteSpent += notional + feeQ;
        feesPaid += feeQ;
        basePos += amt;
        fills += 1;
        openBuys += 1;
      }
      if (prev < px && cur >= px && basePos >= amt - 1e-12) {
        const notional = amt * px;
        const feeQ = notional * fee;
        quoteRecv += notional - feeQ;
        feesPaid += feeQ;
        basePos = Math.max(0, basePos - amt);
        fills += 1;
        if (openBuys > 0) {
          openBuys -= 1;
          cycles += 1;
        }
      }
    }
    markEquity(cur);
    prev = cur;
  }

  const last = candles[candles.length - 1];
  const mark = Number(last && last.close) || (lo + hi) / 2;
  const markValue = basePos * mark;
  const cashPnl = quoteRecv - quoteSpent + markValue;
  const feeAssess = assessGridFees({
    lower: lo,
    upper: hi,
    grids,
    feeBps: fee * 10000,
  });

  let verdict = "neutral";
  let verdictText = "样本不足或接近打平，建议加长周期或调整格距后再测";
  if (fills >= 4) {
    if (cashPnl > feesPaid * 0.5 && maxDrawdownPct < 25) {
      verdict = "positive";
      verdictText = "费后现金口径为正且回撤可控（粗估），可考虑小额实盘验证";
    } else if (cashPnl < 0 || maxDrawdownPct >= 35) {
      verdict = "negative";
      verdictText = "费后偏负或回撤偏大，建议加宽格距/缩小仓位后再测";
    }
  }

  return {
    candles: candles.length,
    fills,
    cycles,
    basePos,
    quoteSpent,
    quoteRecv,
    feesPaid,
    markPrice: mark,
    cashPnl,
    maxDrawdown,
    maxDrawdownPct,
    minEquity: Number.isFinite(minEquity) ? minEquity : 0,
    peakEquity,
    feeAssess,
    verdict,
    verdictText,
    note: "粗估：收盘价穿越格线即成交，未模拟挂单深度与滑点；用于费后方向与回撤参考。",
  };
}

async function fetchBinanceKlines({ base, quote, interval = "1h", limit = 168 }) {
  const symbol = `${String(base).toUpperCase()}${String(quote).toUpperCase()}`;
  const qs = new URLSearchParams({
    symbol,
    interval: String(interval),
    limit: String(Math.min(1000, Math.max(10, Number(limit) || 168))),
  });
  const url = `https://api.binance.com/api/v3/klines?${qs}`;
  const r = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`拉取K线失败: ${r.status}`);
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

module.exports = {
  backtestGrid,
  fetchBinanceKlines,
};
