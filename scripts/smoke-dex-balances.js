"use strict";

/**
 * Smoke: DEX balance path must NOT require Binance API.
 */
const path = require("path");
const fs = require("fs");
const { getVenue } = require("../src/core/venues");
const { LocalDb } = require("../src/core/db");
const { GatewayManager } = require("../src/core/gatewayManager");
const { loadConfig } = require("../src/core/config");

const root = path.join(__dirname, "..");
const resourcesPath = path.join(root, "release", "win-unpacked", "resources");
const userData = path.join(process.env.APPDATA || "", "hummingbot-pc");

async function main() {
  const cfg = loadConfig(root);
  const db = await new LocalDb(userData, {
    fernetKey: cfg.custodyFernetKey,
  }).init();

  // Force Base venue for this smoke (matches user's screenshot)
  db.setState("venue_id", "base_uniswap");
  const venue = getVenue(db.getVenueId());
  if (venue.venue_kind !== "dex") throw new Error("not dex");

  const gateway = new GatewayManager({
    appRoot: root,
    resourcesPath: fs.existsSync(path.join(resourcesPath, "gateway"))
      ? resourcesPath
      : path.join(root, "vendor"),
    userDataPath: userData,
  });

  if (!(await gateway.ping())) {
    const started = await gateway.ensureStarted();
    if (!started.ok) throw new Error(started.error || "Gateway offline");
  }

  const w = db.getMainWallet(venue.wallet_kind);
  if (!w) throw new Error("no wallet");
  if (!Number(w.gateway_bound || 0)) throw new Error("not gateway_bound");

  // Same logic as hb:balances DEX branch
  const tokens = Array.from(
    new Set(
      [venue.native_symbol, venue.default_quote, venue.default_base].filter(Boolean)
    )
  );
  const data = await gateway.request(
    "POST",
    `/chains/${venue.gateway_chain}/balances`,
    {
      network: venue.gateway_network,
      address: w.address,
      tokens,
    }
  );
  const all = {};
  for (const [k, v] of Object.entries((data && data.balances) || {})) {
    all[k] = String(v);
  }
  if (Array.isArray(data && data.tokens)) {
    for (const t of data.tokens) {
      if (t && t.symbol != null) all[String(t.symbol)] = String(t.balance);
    }
  }
  const nativeAmt = all[venue.native_symbol] || "0";
  const stableAmt = all[venue.default_quote] || "0";
  db.updateDexBalances(venue.wallet_kind, {
    nativeCol: venue.bal_native_col,
    stableCol: venue.bal_stable_col,
    native: nativeAmt,
    stable: stableAmt,
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        source: "gateway",
        venue: venue.id,
        address: w.address,
        all,
        persisted: {
          native: nativeAmt,
          stable: stableAmt,
        },
      },
      null,
      2
    )
  );
  console.log("SMOKE_OK");
}

main().catch((e) => {
  console.error("SMOKE_FAIL", e && e.message ? e.message : e);
  process.exit(1);
});
