"use strict";

/**
 * End-to-end-ish smoke for: paper on → quote → sim swap → grid save → grid sim.
 * Mirrors electron/main.js DEX paper handlers without launching Electron.
 */
const path = require("path");
const fs = require("fs");
const { LocalDb } = require("../src/core/db");
const { loadConfig } = require("../src/core/config");
const { getVenue } = require("../src/core/venues");
const { GatewayManager } = require("../src/core/gatewayManager");
const {
  getPaperState,
  setPaperState,
  applySimSwap,
  runGridSimRound,
  defaultMid,
} = require("../src/core/paper");

const root = path.join(__dirname, "..");
const userData = path.join(
  process.env.APPDATA || process.env.TEMP,
  "hummingbot-pc"
);
const resourcesPath = path.join(root, "release", "win-unpacked", "resources");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function dexQuote(gateway, venue, paper, payload) {
  const base = String(payload.base || venue.default_base).trim();
  const quote = String(payload.quote || venue.default_quote).trim();
  const side = String(payload.side || "SELL").toUpperCase();
  const amount = Number(payload.amount);
  assert(amount > 0, "amount invalid");

  const preferPaper = paper.enabled || payload.forcePaper;
  const tryGw = async (poolType) => {
    if (!(await gateway.ping())) {
      const started = await gateway.ensureStarted();
      if (!started.ok) throw new Error(started.error || "gw offline");
    }
    return gateway.request("GET", `/trading/${poolType}/quote-swap`, null, {
      chainNetwork: venue.chain_network,
      connector: venue.connector,
      baseToken: base,
      quoteToken: quote,
      amount,
      side,
      slippagePct: 1,
    });
  };

  if (!preferPaper) {
    try {
      let data;
      try {
        data = await tryGw("clmm");
      } catch {
        data = await tryGw("amm");
      }
      const amountOut =
        data.amountOut != null
          ? Number(data.amountOut)
          : data.outAmount != null
            ? Number(data.outAmount)
            : null;
      let price =
        data.price != null
          ? Number(data.price)
          : amountOut != null && amount > 0
            ? side === "SELL"
              ? amountOut / amount
              : amount / amountOut
            : null;
      return {
        source: "gateway",
        base,
        quote,
        side,
        amount,
        price,
        amountOut,
      };
    } catch (e) {
      if (!paper.enabled) throw e;
    }
  }

  const mid = defaultMid(venue.id);
  return {
    source: "paper",
    base,
    quote,
    side,
    amount,
    price: mid,
    amountOut: side === "SELL" ? amount * mid * 0.999 : amount,
    note: "paper mid",
  };
}

async function main() {
  const cfg = loadConfig(root);
  assert(fs.existsSync(path.join(userData, "local-store", "pc.db")), "missing userData pc.db — open app once first");

  const db = await new LocalDb(userData, { fernetKey: cfg.custodyFernetKey }).init();
  db.setState("venue_id", "eth_uniswap");
  const venue = getVenue(db.getVenueId());
  assert(venue.venue_kind === "dex", "venue not dex");

  // 1) enable paper with known balances
  setPaperState(db, { enabled: true, native: "10", stable: "10000" });
  let paper = getPaperState(db);
  assert(paper.enabled, "paper not enabled");
  console.log("STEP1 paper_on", { native: paper.native, stable: paper.stable });

  const gateway = new GatewayManager({
    appRoot: root,
    resourcesPath: fs.existsSync(path.join(resourcesPath, "gateway"))
      ? resourcesPath
      : path.join(root, "vendor"),
    userDataPath: userData,
  });

  // 2) quote (paper preferred because enabled)
  const q = await dexQuote(gateway, venue, paper, {
    base: venue.default_base,
    quote: venue.default_quote,
    side: "SELL",
    amount: 0.01,
  });
  assert(q.price > 0, "quote price missing");
  console.log("STEP2 quote", { source: q.source, price: q.price, amount: q.amount });

  // 3) sim swap
  const before = { ...getPaperState(db) };
  const fill = applySimSwap(before, {
    side: "SELL",
    amount: 0.01,
    price: q.price,
  });
  setPaperState(db, { native: fill.native, stable: fill.stable });
  db.addTrade({
    side: "SELL",
    base_token: venue.default_base,
    quote_token: venue.default_quote,
    amount_in: fill.amountIn,
    amount_out: fill.amountOut,
    tx_or_order: `PAPER-SMOKE-${Date.now()}`,
    status: "sim",
    detail: `[模拟] smoke price=${fill.price}`,
  });
  paper = getPaperState(db);
  assert(Number(paper.native) < Number(before.native), "native should decrease after SELL");
  assert(Number(paper.stable) > Number(before.stable), "stable should increase after SELL");
  console.log("STEP3 sim_swap", {
    native: `${before.native}→${paper.native}`,
    stable: `${before.stable}→${paper.stable}`,
  });

  // 4) grid save + one sim round
  const grid = {
    lower: Math.round(q.price * 0.9),
    upper: Math.round(q.price * 1.1),
    grids: 4,
    amountPerGrid: 0.02,
    base: venue.default_base,
    quote: venue.default_quote,
  };
  setPaperState(db, { grid });
  const beforeGrid = getPaperState(db);
  const round = runGridSimRound(beforeGrid, grid, q.price);
  setPaperState(db, {
    native: round.paper.native,
    stable: round.paper.stable,
    grid,
  });
  for (const f of round.fills) {
    db.addTrade({
      side: f.side,
      base_token: grid.base,
      quote_token: grid.quote,
      amount_in: f.amountIn,
      amount_out: f.amountOut,
      tx_or_order: `GRID-SMOKE-${Date.now()}-${f.side}`,
      status: "sim",
      detail: `[模拟网格] smoke px=${f.price} mid=${round.mid}`,
    });
  }
  assert(round.fills.length >= 1, "grid should produce fills");
  const trades = db.listTrades(20);
  const simCount = trades.filter(
    (t) => t.status === "sim" || String(t.detail || "").includes("[模拟]")
  ).length;
  assert(simCount >= 1, "no sim trades in db");

  const after = getPaperState(db);
  console.log("STEP4 grid_sim", {
    mid: round.mid,
    fills: round.fills.length,
    paper: { native: after.native, stable: after.stable },
    recentSimTrades: simCount,
  });

  // optional: try real gateway quote once (does not fail the smoke)
  let gwQuote = null;
  try {
    setPaperState(db, { enabled: false });
    gwQuote = await dexQuote(gateway, venue, getPaperState(db), {
      base: venue.default_base,
      quote: venue.default_quote,
      side: "SELL",
      amount: 0.01,
      forcePaper: false,
    });
    console.log("STEP5 gateway_quote_optional", {
      source: gwQuote.source,
      price: gwQuote.price,
    });
  } catch (e) {
    console.log("STEP5 gateway_quote_optional SKIP", String(e.message || e).slice(0, 160));
  } finally {
    // restore paper for the user's UI session
    setPaperState(db, {
      enabled: true,
      native: after.native,
      stable: after.stable,
      grid,
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        venue: venue.id,
        quoteSource: q.source,
        quotePrice: q.price,
        gridFills: round.fills.length,
        paper: getPaperState(db),
        gatewayQuoteTried: Boolean(gwQuote),
      },
      null,
      2
    )
  );
  console.log("SMOKE_LOOP_OK");

  // stop gateway child if we started one
  try {
    gateway.stop();
  } catch {
    /* ignore */
  }
  process.exit(0);
}

main().catch((e) => {
  console.error("SMOKE_LOOP_FAIL", e && e.stack ? e.stack : e);
  process.exit(1);
});
