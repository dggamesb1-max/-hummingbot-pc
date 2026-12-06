"use strict";

const { binanceSymbol } = require("../binance");
const { okxSymbol } = require("../okx");

/**
 * Live execution adapters for strategy engine.
 */

/**
 * @param {string} connector
 * @param {string} base
 * @param {string} quote
 */
function cexSymbol(connector, base, quote) {
  if (String(connector).toLowerCase() === "okx") {
    return okxSymbol(base, quote);
  }
  return binanceSymbol(base, quote);
}

/**
 * @param {any} client
 * @param {{ base: string, quote: string, side: string, amountBase?: number, amountQuote?: number }} order
 * @param {string} [connector]
 */
async function executeCexMarket(client, order, connector = "binance") {
  const symbol = cexSymbol(connector, order.base, order.quote);
  const side = String(order.side).toUpperCase();
  let result;
  if (side === "BUY" && order.amountQuote != null) {
    result = await client.marketOrder({
      symbol,
      side: "BUY",
      quoteOrderQty: String(order.amountQuote),
    });
  } else if (side === "BUY" && order.amountBase != null) {
    result = await client.marketOrder({
      symbol,
      side: "BUY",
      quantity: String(order.amountBase),
    });
  } else if (side === "SELL" && order.amountBase != null) {
    result = await client.marketOrder({
      symbol,
      side: "SELL",
      quantity: String(order.amountBase),
    });
  } else {
    throw new Error("CEX 下单参数不完整");
  }
  return {
    venueKind: "cex",
    connector: String(connector || "binance"),
    orderId: String(result.orderId || ""),
    executedQty: String(result.executedQty || ""),
    cumQuote: String(result.cummulativeQuoteQty || ""),
    status: String(result.status || "ok"),
    raw: result,
  };
}

/**
 * Place resting CEX limit order (not treated as fill).
 * @param {any} client
 * @param {{ base: string, quote: string, side: string, amountBase: number, price: number }} order
 * @param {string} [connector]
 */
async function executeCexLimit(client, order, connector = "binance") {
  const { applyFilters, getCexFilters } = require("./filters");
  const symbol = cexSymbol(connector, order.base, order.quote);
  const side = String(order.side).toUpperCase();
  if (!(Number(order.amountBase) > 0) || !(Number(order.price) > 0)) {
    throw new Error("限价单数量或价格无效");
  }
  let price = Number(order.price);
  let qty = Number(order.amountBase);
  try {
    const filters = await getCexFilters(client, connector, symbol);
    const rounded = applyFilters(filters, { price, amount: qty });
    if (!rounded.ok) {
      throw new Error(`精度/名义不符：${rounded.reasons.join("；")}`);
    }
    price = rounded.price;
    qty = rounded.amount;
  } catch (e) {
    if (String(e.message || "").includes("精度/名义")) throw e;
    // filter fetch failed — still try raw with light rounding
    price = Number(price.toFixed(8));
    qty = Number(qty.toFixed(8));
  }
  const result = await client.limitOrder({
    symbol,
    side,
    quantity: String(qty),
    price: String(price),
  });
  return {
    venueKind: "cex",
    connector: String(connector || "binance"),
    orderId: String(result.orderId || ""),
    executedQty: String(result.executedQty || "0"),
    cumQuote: String(result.cummulativeQuoteQty || "0"),
    status: String(result.status || "NEW"),
    price,
    amount: qty,
    side,
    raw: result,
  };
}

/**
 * @param {any} client
 * @param {{ base: string, quote: string, orderId: string }} order
 * @param {string} [connector]
 */
async function cancelCexOrder(client, order, connector = "binance") {
  const symbol = cexSymbol(connector, order.base, order.quote);
  const result = await client.cancelOrder({
    symbol,
    orderId: order.orderId,
  });
  return {
    orderId: String(order.orderId),
    status: "CANCELED",
    raw: result,
  };
}

/**
 * @param {any} client
 * @param {{ base: string, quote: string }} order
 * @param {string} [connector]
 */
async function listCexOpenOrders(client, order, connector = "binance") {
  const symbol = cexSymbol(connector, order.base, order.quote);
  const rows = await client.openOrders(symbol);
  return Array.isArray(rows) ? rows : [];
}

/**
 * @param {import('../gatewayManager').GatewayManager} gateway
 * @param {object} venue
 * @param {{ address: string }} wallet
 * @param {{ base: string, quote: string, side: string, amount: number, slippagePct?: number }} order
 */
async function executeDexSwap(gateway, venue, wallet, order) {
  if (!(await gateway.ping())) {
    const started = await gateway.ensureStarted();
    if (!started.ok) throw new Error(started.error || "Gateway 离线");
  }
  const body = {
    chainNetwork: venue.chain_network,
    connector: venue.connector,
    walletAddress: wallet.address,
    baseToken: order.base,
    quoteToken: order.quote,
    amount: Number(order.amount),
    side: String(order.side).toUpperCase(),
    slippagePct: Number(order.slippagePct != null ? order.slippagePct : 1),
  };

  let lastErr;
  for (const poolType of ["clmm", "amm"]) {
    try {
      const result = await gateway.request(
        "POST",
        `/trading/${poolType}/execute-swap`,
        body
      );
      const tx =
        (result && (result.signature || result.txHash || result.hash)) ||
        (result && result.data && (result.data.signature || result.data.txHash)) ||
        "";
      return {
        venueKind: "dex",
        poolType,
        orderId: String(tx || `dex-${Date.now()}`),
        raw: result,
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("DEX 兑换失败");
}

/**
 * @param {import('../gatewayManager').GatewayManager} gateway
 * @param {object} venue
 * @param {{ base: string, quote: string, side: string, amount: number }} q
 */
async function quoteDex(gateway, venue, q) {
  if (!(await gateway.ping())) {
    const started = await gateway.ensureStarted();
    if (!started.ok) throw new Error(started.error || "Gateway 离线");
  }
  let lastErr;
  for (const poolType of ["clmm", "amm"]) {
    try {
      const data = await gateway.request(
        "GET",
        `/trading/${poolType}/quote-swap`,
        null,
        {
          chainNetwork: venue.chain_network,
          connector: venue.connector,
          baseToken: q.base,
          quoteToken: q.quote,
          amount: Number(q.amount),
          side: String(q.side).toUpperCase(),
          slippagePct: 1,
        }
      );
      const amountOut =
        data.amountOut != null
          ? Number(data.amountOut)
          : data.outAmount != null
            ? Number(data.outAmount)
            : null;
      let price =
        data.price != null
          ? Number(data.price)
          : amountOut != null && Number(q.amount) > 0
            ? String(q.side).toUpperCase() === "SELL"
              ? amountOut / Number(q.amount)
              : Number(q.amount) / amountOut
            : null;
      return { source: "gateway", poolType, price, amountOut, raw: data };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("DEX 询价失败");
}

module.exports = {
  executeCexMarket,
  executeCexLimit,
  cancelCexOrder,
  listCexOpenOrders,
  executeDexSwap,
  quoteDex,
  cexSymbol,
};
