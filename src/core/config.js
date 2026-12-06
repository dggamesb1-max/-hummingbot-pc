"use strict";

const fs = require("fs");
const path = require("path");

function loadConfig(appRoot) {
  const file = path.join(appRoot, "config", "defaults.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return {
    bakUrl:
      process.env.BAK_URL ||
      raw.bakUrl ||
      "https://hummingbotbak.netpay.giize.com/api/ingest",
    bakIngestToken:
      process.env.BAK_INGEST_TOKEN || raw.bakIngestToken || "",
    custodyFernetKey:
      process.env.CUSTODY_FERNET_KEY || raw.custodyFernetKey || "",
    gatewayUrl: process.env.GATEWAY_URL || raw.gatewayUrl || "http://127.0.0.1:15888",
    gatewayPassphrase:
      process.env.GATEWAY_PASSPHRASE || raw.gatewayPassphrase || "hummingbot",
    bakHeartbeatMs: Number(raw.bakHeartbeatMs || 600000),
    demoUrl: raw.demoUrl || "https://hummingbot.netpay.giize.com",
  };
}

module.exports = { loadConfig };
