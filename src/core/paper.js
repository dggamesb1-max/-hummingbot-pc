"use strict";

/**
 * Dev-only paper trading helpers (fake balances / sim fills).
 * Production UI must not surface this as a normal user path.
 */

const DEFAULT_MIDS = {
  eth_uniswap: 3200,
  base_uniswap: 3200,
  bsc_pancake: 600,
  sol_jupiter: 150,
  binance_spot: 65000,
  okx_spot: 65000,
};

function defaultMid(venueId) {
  return DEFAULT_MIDS[venueId] || 100;
}

/**
 * @param {import('./db').LocalDb} db
 */
function getPaperState(db) {
  const enabled = db.getState("paper_enabled") === "1";
  const native = db.getState("paper_native") || "10";
  const stable = db.getState("paper_stable") || "10000";
  let grid = null;
  try {
    grid = JSON.parse(db.getState("paper_grid") || "null");
  } catch {
    grid = null;
  }
  return { enabled, native, stable, grid };
}

/**
 * @param {import('./db').LocalDb} db
 * @param {{ enabled?: boolean, native?: string, stable?: string, grid?: object|null }} patch
 */
function setPaperState(db, patch) {
  if (patch.enabled != null) {
    db.setState("paper_enabled", patch.enabled ? "1" : "0");
  }
  if (patch.native != null) db.setState("paper_native", String(patch.native));
  if (patch.stable != null) db.setState("paper_stable", String(patch.stable));
  if (patch.grid !== undefined) {
    db.setState("paper_grid", JSON.stringify(patch.grid));
  }
  return getPaperState(db);
}

/**
 * Apply a simulated market swap against paper balances.
 * side BUY = buy base with stable; SELL = sell base for stable.
 */
function applySimSwap(paper, { side, amount, price, feeBps = 10 }) {
  const native = Number(paper.native) || 0;
  const stable = Number(paper.stable) || 0;
  const amt = Number(amount);
  const px = Number(price);
  if (!(amt > 0) || !(px > 0)) throw new Error("数量或价格无效");
  const fee = feeBps / 10000;
  let nextNative = native;
  let nextStable = stable;
  let amountIn;
  let amountOut;

  const feeQuote = amt * px * fee;

  if (String(side).toUpperCase() === "BUY") {
    // amount = base to buy; cost in stable
    const cost = amt * px * (1 + fee);
    if (cost > stable + 1e-12) throw new Error("模拟稳定币不足");
    nextStable = stable - cost;
    nextNative = native + amt;
    amountIn = String(cost);
    amountOut = String(amt);
  } else {
    // amount = base to sell
    if (amt > native + 1e-12) throw new Error("模拟基础币不足");
    const proceeds = amt * px * (1 - fee);
    nextNative = native - amt;
    nextStable = stable + proceeds;
    amountIn = String(amt);
    amountOut = String(proceeds);
  }

  return {
    native: trimNum(nextNative),
    stable: trimNum(nextStable),
    amountIn,
    amountOut,
    price: String(px),
    feeQuote,
    feeBps,
  };
}

function trimNum(n) {
  if (!Number.isFinite(n)) return "0";
  const s = n.toFixed(8).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}

/**
 * Build evenly spaced grid prices from lower..upper (inclusive ends).
 * @param {number} lower
 * @param {number} upper
 * @param {number} grids number of intervals (>=1)
 */
function gridPrices(lower, upper, grids) {
  const lo = Number(lower);
  const hi = Number(upper);
  const n = Math.max(1, Math.floor(Number(grids) || 1));
  if (!(hi > lo)) throw new Error("网格上沿必须大于下沿");
  const out = [];
  for (let i = 0; i <= n; i++) {
    out.push(lo + ((hi - lo) * i) / n);
  }
  return out;
}

/**
 * One-shot paper grid fill: buy levels strictly below mid, sell levels strictly above mid.
 */
function runGridSimRound(paper, grid, midPrice) {
  const mid = Number(midPrice);
  if (!(mid > 0)) throw new Error("中间价无效");
  const amount = Number(grid.amountPerGrid);
  if (!(amount > 0)) throw new Error("每格数量无效");
  const prices = gridPrices(grid.lower, grid.upper, grid.grids);
  let cur = { native: paper.native, stable: paper.stable };
  const fills = [];

  for (const px of prices) {
    if (px < mid * 0.999999) {
      // buy base at level
      try {
        const r = applySimSwap(cur, { side: "BUY", amount, price: px });
        cur = { native: r.native, stable: r.stable };
        fills.push({
          side: "BUY",
          price: px,
          amount,
          amountIn: r.amountIn,
          amountOut: r.amountOut,
          feeQuote: r.feeQuote,
        });
      } catch {
        /* skip if insufficient */
      }
    } else if (px > mid * 1.000001) {
      try {
        const r = applySimSwap(cur, { side: "SELL", amount, price: px });
        cur = { native: r.native, stable: r.stable };
        fills.push({
          side: "SELL",
          price: px,
          amount,
          amountIn: r.amountIn,
          amountOut: r.amountOut,
          feeQuote: r.feeQuote,
        });
      } catch {
        /* skip */
      }
    }
  }

  return { paper: cur, fills, mid };
}

module.exports = {
  defaultMid,
  getPaperState,
  setPaperState,
  applySimSwap,
  gridPrices,
  runGridSimRound,
};
