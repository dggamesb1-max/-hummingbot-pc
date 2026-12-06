"use strict";

/**
 * Venue default one-side fee in bps (taker / swap estimate).
 * Used for grid spacing checks and fallback fee accounting.
 */
function venueFeeBps(venue) {
  if (!venue) return 10;
  if (venue.venue_kind === "cex") {
    if (String(venue.connector).toLowerCase() === "okx") return 10;
    return 10; // Binance spot retail ~0.1%
  }
  // DEX: spread + LP + possible priority fee; conservative estimate
  return 30;
}

/**
 * Prefer user-configured fee tier from db state `fee_tier`.
 * @param {any} db LocalDb-like { getState }
 * @param {any} venue
 * @param {'maker'|'taker'|'limit'|'market'} [kind]
 */
function resolveFeeBps(db, venue, kind = "taker") {
  const fallback = venueFeeBps(venue);
  try {
    const raw = db && db.getState && db.getState("fee_tier");
    if (!raw) return fallback;
    const cfg = typeof raw === "string" ? JSON.parse(raw) : raw;
    const maker = Number(cfg.makerBps);
    const taker = Number(cfg.takerBps);
    const limitAs = String(cfg.limitAs || "maker").toLowerCase();
    const k = String(kind || "taker").toLowerCase();
    if (k === "maker" || (k === "limit" && limitAs === "maker")) {
      return Number.isFinite(maker) ? maker : fallback;
    }
    if (k === "taker" || k === "market" || k === "limit") {
      return Number.isFinite(taker) ? taker : fallback;
    }
    return Number.isFinite(taker) ? taker : fallback;
  } catch {
    return fallback;
  }
}

function defaultFeeTier() {
  return { makerBps: 10, takerBps: 10, limitAs: "maker" };
}

/** Round-trip break-even spacing as percent of mid: 2f/(1-f)*100 */
function breakEvenSpacingPct(feeBpsOneSide) {
  const f = Math.max(0, Number(feeBpsOneSide) || 0) / 10000;
  if (f >= 1) return 100;
  return ((2 * f) / (1 - f)) * 100;
}

function gridSpacingPct(lower, upper, grids) {
  const lo = Number(lower);
  const hi = Number(upper);
  const n = Math.max(1, Math.floor(Number(grids) || 1));
  if (!(hi > lo)) return 0;
  const step = (hi - lo) / n;
  const mid = (hi + lo) / 2;
  if (!(mid > 0)) return 0;
  return (step / mid) * 100;
}

/**
 * Assess whether grid spacing clears fee round-trip (with ~1.5x safety).
 */
function assessGridFees({ lower, upper, grids, feeBps }) {
  const bps = Number(feeBps);
  const fee = Number.isFinite(bps) ? bps : 10;
  const spacingPct = gridSpacingPct(lower, upper, grids);
  const breakEvenPct = breakEvenSpacingPct(fee);
  const safePct = breakEvenPct * 1.5;
  let level = "ok";
  if (!(spacingPct > 0)) level = "bad";
  else if (spacingPct < breakEvenPct) level = "bad";
  else if (spacingPct < safePct) level = "warn";
  return {
    feeBps: fee,
    spacingPct,
    breakEvenPct,
    safePct,
    level,
    ok: level === "ok",
  };
}

/**
 * Extract quote-equivalent fee from CEX raw order payloads.
 */
function extractCexFeeQuote(raw, { quote, base, price }) {
  if (!raw || typeof raw !== "object") return 0;
  let feeQuote = 0;

  // Binance FULL: fills[].commission + commissionAsset
  const fills = Array.isArray(raw.fills) ? raw.fills : [];
  for (const f of fills) {
    const amt = Math.abs(Number(f.commission) || 0);
    if (!(amt > 0)) continue;
    const asset = String(f.commissionAsset || "").toUpperCase();
    const q = String(quote || "").toUpperCase();
    const b = String(base || "").toUpperCase();
    const px = Number(f.price) || Number(price) || 0;
    if (asset === q) feeQuote += amt;
    else if (asset === b && px > 0) feeQuote += amt * px;
    else if (asset === "BNB" && px > 0) {
      /* skip BNB discount conversion without BNB price */
    }
  }
  if (feeQuote > 0) return feeQuote;

  // OKX order detail nested in { placed, detail }
  const detail = raw.detail || raw;
  const fee = Math.abs(Number(detail.fee) || 0);
  if (fee > 0) {
    const asset = String(detail.feeCcy || "").toUpperCase();
    const q = String(quote || "").toUpperCase();
    const b = String(base || "").toUpperCase();
    const px = Number(detail.avgPx) || Number(price) || 0;
    if (asset === q) return fee;
    if (asset === b && px > 0) return fee * px;
  }
  return 0;
}

/** Estimate fee quote from notional when exchange does not return commission. */
function estimateFeeQuote(notional, feeBps) {
  const n = Math.abs(Number(notional) || 0);
  const bps = Math.max(0, Number(feeBps) || 0);
  return (n * bps) / 10000;
}

module.exports = {
  venueFeeBps,
  resolveFeeBps,
  defaultFeeTier,
  breakEvenSpacingPct,
  gridSpacingPct,
  assessGridFees,
  extractCexFeeQuote,
  estimateFeeQuote,
};
