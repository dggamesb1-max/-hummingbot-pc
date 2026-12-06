"use strict";

const path = require("path");
const {
  applySimSwap,
  runGridSimRound,
  setPaperState,
  getPaperState,
} = require("../src/core/paper");
const { LocalDb } = require("../src/core/db");
const { loadConfig } = require("../src/core/config");

async function main() {
  const root = path.join(__dirname, "..");
  const cfg = loadConfig(root);
  const userData = path.join(process.env.TEMP || ".", "hb-paper-smoke");
  const db = await new LocalDb(userData, { fernetKey: cfg.custodyFernetKey }).init();

  setPaperState(db, { enabled: true, native: "10", stable: "10000" });
  let paper = getPaperState(db);
  const swap = applySimSwap(paper, { side: "SELL", amount: 0.1, price: 3200 });
  setPaperState(db, { native: swap.native, stable: swap.stable });
  paper = getPaperState(db);

  const grid = {
    lower: 2800,
    upper: 3600,
    grids: 4,
    amountPerGrid: 0.05,
    base: "WETH",
    quote: "USDT",
  };
  const round = runGridSimRound(paper, grid, 3200);
  setPaperState(db, {
    native: round.paper.native,
    stable: round.paper.stable,
    grid,
  });

  console.log(
    JSON.stringify(
      {
        afterSwap: { native: swap.native, stable: swap.stable },
        gridFills: round.fills.length,
        afterGrid: round.paper,
        paperEnabled: getPaperState(db).enabled,
      },
      null,
      2
    )
  );
  if (round.fills.length < 1) throw new Error("expected grid fills");
  console.log("SMOKE_PAPER_OK");
}

main().catch((e) => {
  console.error("SMOKE_FAIL", e.message || e);
  process.exit(1);
});
