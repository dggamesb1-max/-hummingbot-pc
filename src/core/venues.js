"use strict";

/** @typedef {{
 *  id: string,
 *  label: string,
 *  chain_network: string,
 *  connector: string,
 *  gateway_chain: string,
 *  gateway_network: string,
 *  wallet_kind: string,
 *  chain_tag: string,
 *  native_symbol: string,
 *  default_base: string,
 *  default_quote: string,
 *  deposit_hint: string,
 *  venue_kind: 'dex'|'cex',
 *  bal_native_col?: string,
 *  bal_stable_col?: string,
 * }} Venue */

/** @type {Record<string, Venue>} */
const VENUES = {
  bsc_pancake: {
    id: "bsc_pancake",
    label: "BSC · PancakeSwap",
    chain_network: "ethereum-bsc",
    connector: "pancakeswap",
    gateway_chain: "ethereum",
    gateway_network: "bsc",
    wallet_kind: "evm",
    chain_tag: "bsc",
    native_symbol: "BNB",
    default_base: "WBNB",
    default_quote: "USDT",
    deposit_hint: "请充 BSC 网络 BNB / USDT（BEP20）",
    venue_kind: "dex",
    bal_native_col: "bnb_balance",
    bal_stable_col: "usdt_balance",
  },
  eth_uniswap: {
    id: "eth_uniswap",
    label: "ETH · Uniswap",
    chain_network: "ethereum-mainnet",
    connector: "uniswap",
    gateway_chain: "ethereum",
    gateway_network: "mainnet",
    wallet_kind: "evm",
    chain_tag: "ethereum",
    native_symbol: "ETH",
    default_base: "WETH",
    default_quote: "USDC",
    deposit_hint: "请充 Ethereum 主网 ETH / USDC（ERC20）；EVM 地址与 BSC/Base 相同，切勿混链",
    venue_kind: "dex",
    bal_native_col: "eth_balance",
    bal_stable_col: "eth_usdt_balance",
  },
  base_uniswap: {
    id: "base_uniswap",
    label: "Base · Uniswap",
    chain_network: "ethereum-base",
    connector: "uniswap",
    gateway_chain: "ethereum",
    gateway_network: "base",
    wallet_kind: "evm",
    chain_tag: "base",
    native_symbol: "ETH",
    default_base: "WETH",
    default_quote: "USDC",
    deposit_hint: "请充 Base 网络 ETH / USDC；EVM 地址与 BSC/ETH 相同，切勿混链",
    venue_kind: "dex",
    bal_native_col: "base_balance",
    bal_stable_col: "base_usdc_balance",
  },
  sol_jupiter: {
    id: "sol_jupiter",
    label: "Solana · Jupiter",
    chain_network: "solana-mainnet-beta",
    connector: "jupiter",
    gateway_chain: "solana",
    gateway_network: "mainnet-beta",
    wallet_kind: "solana",
    chain_tag: "solana",
    native_symbol: "SOL",
    default_base: "SOL",
    default_quote: "USDC",
    deposit_hint: "请充 Solana 主网 SOL / USDC（独立 Sol 地址，与 EVM 不同）",
    venue_kind: "dex",
    bal_native_col: "sol_balance",
    bal_stable_col: "sol_usdc_balance",
  },
  binance_spot: {
    id: "binance_spot",
    label: "Binance · 现货",
    chain_network: "",
    connector: "binance",
    gateway_chain: "",
    gateway_network: "",
    wallet_kind: "cex",
    chain_tag: "binance",
    native_symbol: "BNB",
    default_base: "BTC",
    default_quote: "USDT",
    deposit_hint: "资金在您的 Binance 账户。绑定 API 后可在本页交易/网格/提现到白名单。",
    venue_kind: "cex",
  },
  okx_spot: {
    id: "okx_spot",
    label: "OKX · 现货",
    chain_network: "",
    connector: "okx",
    gateway_chain: "",
    gateway_network: "",
    wallet_kind: "cex",
    chain_tag: "okx",
    native_symbol: "OKB",
    default_base: "BTC",
    default_quote: "USDT",
    deposit_hint:
      "资金在您的 OKX 账户。绑定 API（含 Passphrase）后可交易/网格；提现需 Key 具备提现权限且地址已在 OKX 提现白名单。",
    venue_kind: "cex",
  },
};

const DEFAULT_VENUE_ID = "binance_spot";

function getVenue(venueId) {
  const vid = String(venueId || DEFAULT_VENUE_ID).trim();
  return VENUES[vid] || VENUES[DEFAULT_VENUE_ID];
}

function listVenues(kind) {
  return Object.values(VENUES).filter((v) => !kind || v.venue_kind === kind);
}

module.exports = {
  VENUES,
  DEFAULT_VENUE_ID,
  getVenue,
  listVenues,
};
