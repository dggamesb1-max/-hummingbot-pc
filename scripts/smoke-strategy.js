"use strict";

const path = require("path");
const { LocalDb } = require("../src/core/db");
const { loadConfig } = require("../src/core/config");
const { getVenue } = require("../src/core/venues");
const { setPaperState, getPaperState } = require("../src/core/paper");
const { StrategyEngine } = require("../src/core/strategy/engine");

async function main() {
  const root = path.join(__dirname, "..");
  const cfg = loadConfig(root);
  const userData = path.join(process.env.TEMP || ".", "hb-strat-smoke");
  const db = await new LocalDb(userData, { fernetKey: cfg.custodyFernetKey }).init();
  db.setState("venue_id", "eth_uniswap");
  setPaperState(db, { enabled: true, native: "10", stable: "10000" });

  const engine = new StrategyEngine({
    db,
    getVenueId: () => db.getVenueId(),
    getVenue,
    addTrade: (row) => db.addTrade(row),
    intervalMs: 60000,
  });

  const tpls = engine.templates();
  if (tpls.length < 2) throw new Error("need grid+dca templates");

  const grid = engine.create({
    templateId: "grid",
    name: "smoke-grid",
    params: {
      lower: 2800,
      upper: 3600,
      grids: 4,
      amountPerGrid: 0.02,
      base: "WETH",
      quote: "USDT",
    },
  });
  engine.start(grid.id);
  const g1 = await engine.tick(grid.id, { mid: 3200, force: true });
  const g2 = await engine.tick(grid.id, { fullRound: true, mid: 3200 });
  engine.stop(grid.id);

  const dca = engine.create({
    templateId: "dca",
    name: "smoke-dca",
    params: {
      amountStable: 50,
      intervalSec: 3,
      maxRounds: 3,
      base: "WETH",
      quote: "USDT",
    },
  });
  engine.start(dca.id);
  await engine.tick(dca.id, { force: true, mid: 3200 });
  await engine.tick(dca.id, { force: true, mid: 3100 });
  await engine.tick(dca.id, { force: true, mid: 3000 });
  const dcaAfter = engine.get(dca.id);

  const trades = db.listTrades(50);
  const sim = trades.filter((t) => t.status === "sim");
  const paper = getPaperState(db);

  console.log(
    JSON.stringify(
      {
        templates: tpls.map((t) => t.id),
        gridFillsTick: (g1.fills || []).length,
        gridFillsRound: (g2.fills || []).length,
        dcaStatus: dcaAfter.status,
        dcaRounds: dcaAfter.runtime.rounds,
        simTrades: sim.length,
        paper,
        instances: engine.list().length,
      },
      null,
      2
    )
  );

  if ((g1.fills || []).length < 1 && (g2.fills || []).length < 1) {
    throw new Error("grid produced no fills");
  }
  if (Number(dcaAfter.runtime.rounds) < 3) throw new Error("dca rounds incomplete");
  if (sim.length < 3) throw new Error("expected sim trades");
  console.log("SMOKE_STRATEGY_OK");
  engine.dispose();
}

main().catch((e) => {
  console.error("SMOKE_FAIL", e && e.stack ? e.stack : e);
  process.exit(1);
});
