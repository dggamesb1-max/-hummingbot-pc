"use strict";

const $ = (id) => document.getElementById(id);

/** @type {any} */
let state = null;
/** @type {any} */
let lastDexQuote = null;

function flash(msg, kind = "ok") {
  const el = $("flash");
  el.textContent = msg;
  el.classList.remove("hidden", "ok", "error");
  el.classList.add(kind === "error" ? "error" : "ok");
}

function setTab(name) {
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.getAttribute("data-tab") === name);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("hidden", p.id !== `panel-${name}`);
  });
}

function fillVenueSelect() {
  const venue = state.venue;
  const list =
    venue.venue_kind === "cex" ? state.venuesCex : state.venuesDex;
  const sel = $("venueSelect");
  sel.innerHTML = list
    .map(
      (v) =>
        `<option value="${v.id}" ${v.id === venue.id ? "selected" : ""}>${v.label}</option>`
    )
    .join("");
  $("kindDex").classList.toggle("active", venue.venue_kind === "dex");
  $("kindCex").classList.toggle("active", venue.venue_kind === "cex");
}

function computeNext() {
  const v = state.venue;
  const cex = state.cex || {};
  if (v.venue_kind === "cex") {
    if (!cex.bound) {
      return {
        title: `绑定 ${v.label} API`,
        desc:
          v.connector === "okx"
            ? "需要 API Key、Secret 与 Passphrase；提现仅到白名单。"
            : "使用您自己的 API Key；可保留提现权限，提现仅到白名单。",
        tab: "trade",
        action: "bind",
      };
    }
    return {
      title: "可以开始交易",
      desc: "先查价，再小额试单；确认无误后再开网格。",
      tab: "trade",
      action: "order",
    };
  }
  const wallets = state.wallets || {};
  const needKind = v.wallet_kind === "solana" ? "solana" : "evm";
  const activeWallet =
    state.wallet || wallets[needKind] || wallets.evm || null;
  if (!activeWallet) {
    return {
      title: needKind === "solana" ? "生成 Solana 托管地址" : "生成 EVM 托管地址",
      desc:
        needKind === "solana"
          ? "开通 Sol 地址后，才能在 Jupiter 充值与交易。"
          : "开通 EVM 地址后，可在 BSC / ETH / Base 充值与交易。",
      tab: "deposit",
      action: "create",
    };
  }
  if (!Number(activeWallet.gateway_bound || 0)) {
    return {
      title: "绑定 Gateway",
      desc: `绑定后才能在 ${v.label} 报价、兑换与自动策略。`,
      tab: "trade",
      action: "gateway",
    };
  }
  const paperOn = Boolean(state.paper && state.paper.enabled);
  return {
    title: paperOn ? "可模拟报价 / 网格" : "可以开始交易",
    desc: paperOn
      ? "模拟盘已开：可询价、假成交与网格模拟（非主网实盘）。"
      : "可询价；真兑换需链上余额。开发可用模拟盘测网格。",
    tab: "trade",
    action: "dex",
  };
}

function renderOverview() {
  const v = state.venue;
  const cex = state.cex || {};
  $("badgeVenue").textContent = v.label;
  $("badgeTerms").textContent = state.termsOk ? "协议已签" : "未签协议";
  $("badgeTerms").classList.toggle("badge-ok", state.termsOk);
  const gwOn = Boolean(state.gateway && state.gateway.online);
  $("badgeGw").textContent = gwOn ? "Gateway 在线" : "Gateway 离线";
  $("badgeGw").classList.toggle("badge-ok", gwOn);
  $("badgeGw").classList.toggle("badge-bad", !gwOn);
  $("ovNativeLabel").textContent = v.native_symbol;
  $("ovStableLabel").textContent = v.default_quote;
  $("depositHint").textContent =
    v.venue_kind === "dex"
      ? "按网络查看充值地址。交易场所仍在「交易」页切换，与下列地址列表无关。"
      : v.deposit_hint;

  if (v.venue_kind === "cex") {
    const needPass = v.connector === "okx";
    $("ovAddrLabel").textContent = `${v.label} 账户`;
    $("ovAddr").textContent = cex.bound
      ? `API ${cex.maskedKey}`
      : `尚未绑定 ${v.label} API`;
    $("ovMeta").textContent = cex.bound ? "API 已绑定" : "API 未绑定";
    $("ovNative").textContent = state._balNative || "—";
    $("ovStable").textContent = state._balStable || "—";
    if ($("depositCexHint")) {
      $("depositCexHint").textContent = `请在 ${v.label} App/Web 充值后点刷新。余额来自您绑定的 API。`;
    }
    $("depositCex").classList.remove("hidden");
    $("depositDex").classList.add("hidden");
    $("tradeCex").classList.remove("hidden");
    $("tradeDex").classList.add("hidden");
    $("cexBoundBox").classList.toggle("hidden", !cex.bound);
    $("bindForm").classList.toggle("hidden", cex.bound);
    $("stepBind").classList.toggle("done", cex.bound);
    $("stepBind").classList.toggle("active", !cex.bound);
    $("stepBind").textContent = `1. 绑定 ${v.connector === "okx" ? "OKX" : "Binance"} API`;
    if ($("cexPassLabel")) {
      $("cexPassLabel").classList.toggle("hidden", !needPass);
      const passInput = $("cexPassphrase");
      if (passInput) passInput.required = needPass;
    }
    if (cex.bound) {
      $("cexMasked").textContent = cex.maskedKey || "****";
      const meta = cex.meta || {};
      $("cexCanTrade").textContent =
        meta.can_trade === true ? "开" : meta.can_trade === false ? "关" : "—";
    }
  } else {
    const wallets = state.wallets || {};
    const evmW = wallets.evm || null;
    const solW = wallets.solana || null;
    const w =
      state.wallet ||
      (v.wallet_kind === "solana" ? solW : evmW) ||
      evmW ||
      solW ||
      {};
    if (!state.wallet && w && w.address) state.wallet = w;
    $("ovAddrLabel").textContent = "多链托管";
    if (evmW && solW) {
      $("ovAddr").textContent = `EVM ${evmW.address}`;
      $("ovMeta").textContent = `EVM 已开 · Sol ${solW.address.slice(0, 6)}… · 当前 ${v.chain_tag.toUpperCase()}`;
    } else if (evmW) {
      $("ovAddr").textContent = evmW.address;
      $("ovMeta").textContent = `EVM 已开（BSC/ETH/Base 同址）· Sol 未开 · 当前 ${v.chain_tag.toUpperCase()}`;
    } else if (solW) {
      $("ovAddr").textContent = solW.address;
      $("ovMeta").textContent = `Sol 已开 · EVM 未开 · 当前 ${v.chain_tag.toUpperCase()}`;
    } else {
      $("ovAddr").textContent = "尚未生成托管地址";
      $("ovMeta").textContent = "钱包未开通 · 请到充值页生成";
    }
    const paper = state.paper || {};
    const paperOn = Boolean(paper.enabled);
    if (paperOn) {
      $("ovNative").textContent = paper.native != null ? paper.native : "—";
      $("ovStable").textContent = paper.stable != null ? paper.stable : "—";
      state._balNative = paper.native;
      state._balStable = paper.stable;
    } else {
      const nativeFromDb =
        (v.bal_native_col &&
        w[v.bal_native_col] != null &&
        w[v.bal_native_col] !== ""
          ? w[v.bal_native_col]
          : null) || state._balNative;
      const stableFromDb =
        (v.bal_stable_col &&
        w[v.bal_stable_col] != null &&
        w[v.bal_stable_col] !== ""
          ? w[v.bal_stable_col]
          : null) || state._balStable;
      $("ovNative").textContent =
        nativeFromDb != null && nativeFromDb !== "" ? nativeFromDb : "—";
      $("ovStable").textContent =
        stableFromDb != null && stableFromDb !== "" ? stableFromDb : "—";
    }
    $("depositCex").classList.add("hidden");
    $("depositDex").classList.remove("hidden");
    $("tradeCex").classList.add("hidden");
    $("tradeDex").classList.remove("hidden");
    renderDepositChains();
    const hasActive = Boolean(state.wallet && state.wallet.address);
    $("dexHasWallet").classList.toggle("hidden", !hasActive);
    const gwBound = hasActive && Number(state.wallet.gateway_bound);
    $("stepGw").classList.toggle("done", gwBound);
    $("stepGw").classList.toggle("active", !gwBound);
    $("stepQuote").classList.toggle("done", Boolean(lastDexQuote));
    $("stepQuote").classList.toggle("active", gwBound || paperOn);
    const strats = state.strategies || [];
    const running = strats.some((s) => s.status === "running");
    $("stepGrid").classList.toggle("done", strats.length > 0);
    $("stepGrid").classList.toggle("active", paperOn || running);
    $("dexQBase").value = v.default_base;
    $("dexQQuote").value = v.default_quote;
    fillStratTemplateSelect();
    renderStrategies(strats);
  }

  fillVenueSelect();
  const next = computeNext();
  $("nextTitle").textContent = next.title;
  $("nextDesc").textContent = next.desc;
  $("btnNext").dataset.tab = next.tab;
  $("btnNext").dataset.action = next.action;

  renderWhitelist(state.whitelist || []);
  renderTrades(state.trades || []);
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderDepositChains() {
  const box = $("depositChainList");
  const noEvm = $("dexNoWallet");
  if (!box) return;
  const wallets = state.wallets || {};
  const evmW = wallets.evm || null;
  const solW = wallets.solana || null;
  if (noEvm) noEvm.classList.toggle("hidden", Boolean(evmW));
  const dexVenues = state.venuesDex || [];
  box.innerHTML = dexVenues
    .map((dv) => {
      const isSol = dv.wallet_kind === "solana";
      const w = isSol ? solW : evmW;
      const tag = String(dv.chain_tag || "").toUpperCase();
      const title = escHtml(dv.label);
      const hint = escHtml(dv.deposit_hint || "");
      if (!w || !w.address) {
        const kind = isSol ? "solana" : "evm";
        const btnLabel = isSol ? "生成 Solana 地址" : "生成 EVM 地址";
        return `<div class="chain-card" data-chain="${escHtml(dv.id)}">
          <div class="chain-card-head">
            <span class="chain-card-title">${title}</span>
            <span class="chain-card-tag">${escHtml(tag)}</span>
          </div>
          <p class="chain-card-hint">${hint}</p>
          <div class="chain-card-actions">
            <button type="button" class="btn btn-primary btn-sm" data-create-wallet="${kind}">${btnLabel}</button>
          </div>
        </div>`;
      }
      const addr = escHtml(w.address);
      const shared = isSol ? "" : `<span class="muted-sm"> · EVM 同址</span>`;
      return `<div class="chain-card" data-chain="${escHtml(dv.id)}">
        <div class="chain-card-head">
          <span class="chain-card-title">${title}</span>
          <span class="chain-card-tag">${escHtml(tag)} · ${escHtml(dv.native_symbol)}</span>
        </div>
        <div class="chain-card-addr mono">${addr}${shared}</div>
        <p class="chain-card-hint">${hint}</p>
        <div class="chain-card-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-copy-addr="${addr}">复制地址</button>
        </div>
      </div>`;
    })
    .join("");
}

function renderBalances(all) {
  const entries = Object.entries(all || {}).sort((a, b) =>
    a[0].localeCompare(b[0])
  );
  const box = $("balBox");
  if (!entries.length) {
    box.textContent = "暂无非零余额";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = entries
    .map(
      ([asset, amt]) =>
        `<div class="bal-row"><span class="asset mono">${asset}</span><span class="amt mono">${amt}</span></div>`
    )
    .join("");
  const v = state.venue;
  state._balNative = all[v.native_symbol] || all.BNB || "0";
  state._balStable = all[v.default_quote] || all.USDT || "0";
  $("ovNative").textContent = state._balNative;
  $("ovStable").textContent = state._balStable;
}

function fillWithdrawSelect(rows) {
  const sel = $("withdrawWl");
  if (!sel) return;
  const list = rows || [];
  sel.innerHTML = list.length
    ? list
        .map(
          (r) =>
            `<option value="${r.id}">${r.asset || "?"}/${r.network || "?"} · ${String(r.address).slice(0, 10)}…${String(r.address).slice(-6)}</option>`
        )
        .join("")
    : `<option value="">暂无白名单</option>`;
}

function renderWhitelist(rows) {
  const box = $("wlTable");
  fillWithdrawSelect(rows);
  if (!rows.length) {
    box.textContent = "暂无白名单";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = rows
    .map(
      (r) =>
        `<div class="bal-row"><span class="asset">${r.asset || ""}/${
          r.network || ""
        }</span><span class="amt mono">${r.address} <button data-wl="${
          r.id
        }" class="btn btn-danger" style="padding:.25rem .6rem;font-size:.75rem">删</button></span></div>`
    )
    .join("");
  box.querySelectorAll("[data-wl]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await window.hb.whitelistDelete(btn.getAttribute("data-wl"));
      state.whitelist = res.whitelist;
      renderWhitelist(res.whitelist);
      flash("已删除白名单", "ok");
    });
  });
}

function renderTrades(rows) {
  const box = $("tradeTable");
  if (!rows.length) {
    box.textContent = "暂无记录";
    box.classList.add("muted");
    return;
  }
  box.innerHTML = rows
    .map((r) => {
      const tag =
        r.status === "live" || String(r.detail || "").includes("[实盘]")
          ? " ·实盘"
          : r.status === "sim" || String(r.detail || "").includes("[模拟]")
            ? " ·模拟"
            : "";
      return `<div class="bal-row"><span class="asset">${r.side} ${r.base_token}/${r.quote_token}${tag}</span><span class="amt mono">${r.amount_in} → ${r.amount_out || ""} · ${r.tx_or_order || ""}</span></div>`;
    })
    .join("");
}

const DEV_PASS = "612345";
const DEV_FLAG_KEY = "hb_dev_unlocked";
const DEV_OPTS_KEY = "hb_dev_opts";
let verClicks = 0;
let verClickTimer = null;

function loadDevOpts() {
  try {
    return JSON.parse(sessionStorage.getItem(DEV_OPTS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveDevOpts(opts) {
  sessionStorage.setItem(DEV_OPTS_KEY, JSON.stringify(opts));
}

function isDevUnlocked() {
  return sessionStorage.getItem(DEV_FLAG_KEY) === "1";
}

function setDevUnlocked(on) {
  if (on) sessionStorage.setItem(DEV_FLAG_KEY, "1");
  else sessionStorage.removeItem(DEV_FLAG_KEY);
  syncDevBadge();
}

function syncDevBadge() {
  const on = isDevUnlocked();
  const paperOn = Boolean(
    (state && state.paper && state.paper.enabled) || loadDevOpts().paperOn
  );
  // Show sim badge whenever paper is on, even if panel locked
  $("badgeDev").classList.toggle("hidden", !(on || paperOn));
  if (paperOn) $("badgeDev").textContent = "开发·模拟";
  else if (on) $("badgeDev").textContent = "开发模式";
}

function openDevPass() {
  $("devPassOverlay").classList.remove("hidden");
  $("devPassInput").value = "";
  setTimeout(() => $("devPassInput").focus(), 30);
}

function closeDevPass() {
  $("devPassOverlay").classList.add("hidden");
}

function fillDevPanel() {
  const paper = (state && state.paper) || {};
  const opts = loadDevOpts();
  const paperOn =
    paper.enabled != null ? Boolean(paper.enabled) : Boolean(opts.paperOn);
  $("devPaperOn").checked = paperOn;
  $("devShowTestnet").checked = Boolean(opts.showTestnet);
  $("devPaperEth").value =
    paper.native != null && paper.native !== ""
      ? String(paper.native)
      : opts.paperEth != null && opts.paperEth !== ""
        ? String(opts.paperEth)
        : "10";
  $("devPaperStable").value =
    paper.stable != null && paper.stable !== ""
      ? String(paper.stable)
      : opts.paperStable != null && opts.paperStable !== ""
        ? String(opts.paperStable)
        : "10000";
  $("devPanelStatus").textContent = paperOn
    ? `模拟盘已开 · 基础币 ${$("devPaperEth").value} / 稳定币 ${$("devPaperStable").value}`
    : "模拟盘未启用";
}

function openDevPanel() {
  fillDevPanel();
  $("devPanelOverlay").classList.remove("hidden");
  syncDevBadge();
}

function closeDevPanel() {
  $("devPanelOverlay").classList.add("hidden");
}

async function persistDevPanel() {
  const opts = {
    paperOn: $("devPaperOn").checked,
    showTestnet: $("devShowTestnet").checked,
    paperEth: String($("devPaperEth").value || "0").trim() || "0",
    paperStable: String($("devPaperStable").value || "0").trim() || "0",
  };
  saveDevOpts(opts);
  try {
    const res = await window.hb.paperSet({
      enabled: opts.paperOn,
      native: opts.paperEth,
      stable: opts.paperStable,
    });
    if (state) state.paper = res.paper;
    if (state && state.venue && state.venue.venue_kind === "dex") {
      renderOverview();
    }
  } catch (e) {
    flash(`保存模拟盘失败：${e.message || e}`, "error");
    return;
  }
  fillDevPanel();
  syncDevBadge();
  flash(
    opts.paperOn ? "已保存：模拟盘开启（开发用）" : "已保存开发者选项",
    "ok"
  );
}

async function reload() {
  const prevLastDex = state && state._lastDexId;
  state = await window.hb.bootstrap();
  state.wallets = state.wallets || { evm: null, solana: null };
  if (prevLastDex) state._lastDexId = prevLastDex;
  if (state.venue && state.venue.venue_kind === "dex") {
    state._lastDexId = state.venue.id;
  }
  $("appVersion").textContent = `v${state.version || "0.1.0"}`;
  if ($("siteIdLabel")) {
    const sid =
      (state.identity && state.identity.site_id) ||
      (state.bak && state.bak.site_id) ||
      "—";
    $("siteIdLabel").textContent = sid;
    $("siteIdLabel").title =
      `本机备份站点 ID：${sid}（多 PC 各不同；CUSTODY_FERNET_KEY / 推送令牌与备份站共用）`;
  }
  syncDevBadge();
  if (!state.termsOk) {
    $("termsGate").classList.remove("hidden");
    $("mainUi").classList.add("hidden");
  } else {
    $("termsGate").classList.add("hidden");
    $("mainUi").classList.remove("hidden");
    renderOverview();
  }
}

document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => setTab(t.getAttribute("data-tab")));
});

$("btnTerms").addEventListener("click", async () => {
  await window.hb.acceptTerms();
  await reload();
  flash("已进入本机控制台", "ok");
});

$("btnNext").addEventListener("click", () => {
  const tab = $("btnNext").dataset.tab;
  setTab(tab);
});

$("kindDex").addEventListener("click", async () => {
  const cur = state.venue;
  if (cur && cur.venue_kind === "dex") {
    fillVenueSelect();
    renderOverview();
    return;
  }
  const last = state._lastDexId;
  const pick =
    (last && (state.venuesDex || []).find((v) => v.id === last)) ||
    (state.venuesDex || [])[0];
  if (!pick) return;
  await window.hb.setVenue({ venueId: pick.id });
  await reload();
});

$("kindCex").addEventListener("click", async () => {
  const cur = state.venue;
  const id =
    cur && cur.venue_kind === "cex"
      ? cur.id
      : ((state.venuesCex || [])[0] || {}).id || "binance_spot";
  await window.hb.setVenue({ venueId: id });
  await reload();
});

$("btnApplyVenue").addEventListener("click", async () => {
  await window.hb.setVenue({ venueId: $("venueSelect").value });
  await reload();
  flash("已切换场所", "ok");
});

async function refreshBalances() {
  try {
    const res = await window.hb.balances();
    if (res.wallet) state.wallet = res.wallet;
    if (res.paper) state.paper = res.paper;
    renderBalances(res.all || {});
    if (res.source === "paper") syncDevBadge();
    flash(
      res.source === "paper"
        ? "模拟余额已更新"
        : res.source === "gateway"
          ? "链上余额已更新"
          : "余额已更新",
      "ok"
    );
  } catch (e) {
    flash(`余额失败：${e.message || e}`, "error");
  }
}

$("btnRefreshBal").addEventListener("click", refreshBalances);
$("btnDepRefresh").addEventListener("click", refreshBalances);
$("btnCexBal").addEventListener("click", refreshBalances);
$("btnDexRefresh").addEventListener("click", refreshBalances);

$("bindForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const btn = $("btnBind");
  const v = state.venue || {};
  btn.disabled = true;
  try {
    const res = await window.hb.bind({
      exchange: v.connector,
      venueId: v.id,
      apiKey: fd.get("apiKey"),
      apiSecret: fd.get("apiSecret"),
      passphrase: fd.get("passphrase") || "",
      label: fd.get("label"),
      allowWithdraw: Boolean(fd.get("allowWithdraw")),
    });
    flash(
      `已绑定 ${v.label || ""} · 交易=${res.info.can_trade ? "开" : "关"}`,
      "ok"
    );
    e.target.reset();
    await reload();
  } catch (err) {
    flash(`绑定失败：${err.message || err}`, "error");
  } finally {
    btn.disabled = false;
  }
});

$("btnUnbind").addEventListener("click", async () => {
  const v = state.venue || {};
  if (!confirm(`确认解除本机 ${v.label || "CEX"} API 绑定？`)) return;
  await window.hb.unbind({ exchange: v.connector });
  await reload();
  flash("已解除绑定", "ok");
});

$("orderForm").side.addEventListener("change", () => {
  $("amountLabel").firstChild.textContent =
    $("orderForm").side.value === "BUY" ? "金额" : "数量";
});

$("btnTicker").addEventListener("click", async () => {
  const fd = new FormData($("orderForm"));
  try {
    const res = await window.hb.ticker({
      base: fd.get("base"),
      quote: fd.get("quote"),
    });
    flash(`${res.symbol} ≈ ${res.price}`, "ok");
  } catch (e) {
    flash(`查价失败：${e.message || e}`, "error");
  }
});

$("orderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const tip =
    fd.get("side") === "BUY"
      ? `确认市价买入约 ${fd.get("amount")} ${fd.get("quote")}？`
      : `确认市价卖出 ${fd.get("amount")} ${fd.get("base")}？`;
  if (!confirm(tip)) return;
  try {
    const res = await window.hb.trialOrder({
      base: fd.get("base"),
      quote: fd.get("quote"),
      side: fd.get("side"),
      amount: fd.get("amount"),
    });
    $("orderResult").classList.remove("hidden");
    $("orderResult").textContent = JSON.stringify(res, null, 2);
    flash(`下单成功 · orderId=${res.orderId}`, "ok");
    await reload();
  } catch (err) {
    flash(`试单失败：${err.message || err}`, "error");
  }
});

async function createCustodyWallet(walletKind) {
  const kind = walletKind === "solana" ? "solana" : "evm";
  try {
    const res = await window.hb.createWallet({ walletKind: kind });
    if (res && res.wallets) state.wallets = res.wallets;
    await reload();
    flash(
      kind === "solana" ? "已生成 Solana 托管地址" : "已生成 EVM 托管地址（BSC/ETH/Base 共用）",
      "ok"
    );
  } catch (e) {
    flash(`生成失败：${e.message || e}`, "error");
  }
}

$("btnCreateWallet").addEventListener("click", async () => {
  const kind = $("btnCreateWallet").dataset.kind || "evm";
  await createCustodyWallet(kind);
});

const depositChainList = $("depositChainList");
if (depositChainList) {
  depositChainList.addEventListener("click", async (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    const createKind = t.getAttribute("data-create-wallet");
    if (createKind) {
      await createCustodyWallet(createKind);
      return;
    }
    const addr = t.getAttribute("data-copy-addr");
    if (addr) {
      try {
        await navigator.clipboard.writeText(addr);
        flash("地址已复制", "ok");
      } catch {
        flash(addr, "ok");
      }
    }
  });
}

async function bindGw() {
  try {
    await window.hb.bindGateway();
    await reload();
    flash("已绑定 Gateway", "ok");
  } catch (e) {
    flash(`绑定 Gateway 失败：${e.message || e}`, "error");
  }
}
$("btnBindGw").addEventListener("click", bindGw);
$("btnBindGw2").addEventListener("click", bindGw);

$("btnGwEnsure").addEventListener("click", async () => {
  const r = await window.hb.gatewayEnsure();
  await reload();
  flash(
    r.online ? "Gateway 在线" : `Gateway 未就绪：${r.error || "离线"}`,
    r.online ? "ok" : "error"
  );
});

$("wlForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const res = await window.hb.whitelistAdd({
    label: fd.get("label"),
    asset: fd.get("asset"),
    network: fd.get("network"),
    address: fd.get("address"),
  });
  state.whitelist = res.whitelist;
  renderWhitelist(res.whitelist);
  e.target.reset();
  flash("已添加白名单", "ok");
});

$("withdrawForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const wlId = $("withdrawWl").value;
  const amount = $("withdrawAmt").value;
  if (!wlId) {
    flash("请先添加并选择白名单", "error");
    return;
  }
  if (!confirm(`确认提现 ${amount} 到所选白名单地址？此操作不可撤销。`)) return;
  try {
    const res = await window.hb.withdraw({
      whitelistId: wlId,
      amount,
      asset: $("withdrawAsset").value || undefined,
    });
    state.trades = res.trades;
    renderTrades(res.trades || []);
    $("withdrawResult").classList.remove("hidden");
    $("withdrawResult").textContent = JSON.stringify(res.result, null, 2);
    flash("提现已提交", "ok");
  } catch (err) {
    flash(`提现失败：${err.message || err}`, "error");
  }
});

$("btnReloadTrades").addEventListener("click", async () => {
  const res = await window.hb.listTrades();
  state.trades = res.trades;
  renderTrades(res.trades);
});

$("linkDemo").addEventListener("click", (e) => {
  e.preventDefault();
  window.hb.openExternal("https://hummingbot.netpay.giize.com");
});

$("linkTelegram").addEventListener("click", (e) => {
  e.preventDefault();
  window.hb.openExternal("https://t.me/hummingbot20261206");
});

$("appVersion").addEventListener("click", (e) => {
  e.preventDefault();
  verClicks += 1;
  if (verClickTimer) clearTimeout(verClickTimer);
  verClickTimer = setTimeout(() => {
    verClicks = 0;
  }, 1200);
  if (verClicks < 3) return;
  verClicks = 0;
  if (isDevUnlocked()) openDevPanel();
  else openDevPass();
});

$("btnDevPassCancel").addEventListener("click", closeDevPass);
$("devPassOverlay").addEventListener("click", (e) => {
  if (e.target === $("devPassOverlay")) closeDevPass();
});
$("devPassForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const pass = String($("devPassInput").value || "");
  if (pass !== DEV_PASS) {
    flash("口令错误", "error");
    return;
  }
  setDevUnlocked(true);
  closeDevPass();
  openDevPanel();
  flash("开发者面板已打开", "ok");
});

$("btnDevClose").addEventListener("click", async () => {
  await persistDevPanel();
  closeDevPanel();
});
$("btnDevLock").addEventListener("click", async () => {
  await persistDevPanel();
  setDevUnlocked(false);
  closeDevPanel();
  flash("已锁定开发者面板", "ok");
});
$("btnDevResetPaper").addEventListener("click", async () => {
  $("devPaperEth").value = "10";
  $("devPaperStable").value = "10000";
  $("devPaperOn").checked = true;
  await persistDevPanel();
  flash("假余额已重置为 10 / 10000", "ok");
});
$("devPaperOn").addEventListener("change", () => {
  persistDevPanel();
});
$("devShowTestnet").addEventListener("change", () => {
  persistDevPanel();
});
$("devPanelOverlay").addEventListener("click", async (e) => {
  if (e.target === $("devPanelOverlay")) {
    await persistDevPanel();
    closeDevPanel();
  }
});

$("btnDexQuote").addEventListener("click", async () => {
  try {
    const res = await window.hb.dexQuote({
      base: $("dexQBase").value,
      quote: $("dexQQuote").value,
      side: $("dexQSide").value,
      amount: $("dexQAmount").value,
    });
    lastDexQuote = res;
    if (res.price) $("gridMid").value = String(res.price);
    $("dexQuoteResult").classList.remove("hidden");
    $("dexQuoteResult").textContent = JSON.stringify(res, null, 2);
    flash(
      res.source === "paper"
        ? `模拟报价 ≈ ${res.price}`
        : `询价成功 ≈ ${res.price}`,
      "ok"
    );
    renderOverview();
  } catch (e) {
    flash(`询价失败：${e.message || e}`, "error");
  }
});

$("btnDexSimSwap").addEventListener("click", async () => {
  try {
    if (!lastDexQuote || !(lastDexQuote.price > 0)) {
      flash("请先询价", "error");
      return;
    }
    const res = await window.hb.paperSimSwap({
      base: $("dexQBase").value,
      quote: $("dexQQuote").value,
      side: $("dexQSide").value,
      amount: $("dexQAmount").value,
      price: lastDexQuote.price,
    });
    state.paper = res.paper;
    state.trades = res.trades;
    renderOverview();
    renderTrades(res.trades || []);
    flash("模拟成交已写入记录", "ok");
  } catch (e) {
    flash(`模拟成交失败：${e.message || e}`, "error");
  }
});

$("btnDexLiveSwap").addEventListener("click", async () => {
  try {
    if (!lastDexQuote) {
      flash("请先询价再确认链上兑换", "error");
      return;
    }
    const tip = `确认链上兑换？\n${$("dexQSide").value} ${$("dexQAmount").value} ${$("dexQBase").value}/${$("dexQQuote").value}\n参考价≈${lastDexQuote.price}\n将消耗 Gas 与本金。`;
    if (!confirm(tip)) return;
    const res = await window.hb.dexSwap({
      base: $("dexQBase").value,
      quote: $("dexQQuote").value,
      side: $("dexQSide").value,
      amount: $("dexQAmount").value,
    });
    state.trades = res.trades;
    renderTrades(res.trades || []);
    $("dexQuoteResult").classList.remove("hidden");
    $("dexQuoteResult").textContent = JSON.stringify(res.result, null, 2);
    flash(`链上兑换已提交 · ${res.result.orderId || ""}`, "ok");
  } catch (e) {
    flash(`链上兑换失败：${e.message || e}`, "error");
  }
});

function fillStratTemplateSelect() {
  const sel = $("stratTemplate");
  if (!sel) return;
  const tpls = state.strategyTemplates || [];
  const cur = sel.value;
  sel.innerHTML = tpls
    .map((t) => `<option value="${t.id}">${t.name}</option>`)
    .join("");
  if (cur && tpls.some((t) => t.id === cur)) sel.value = cur;
  applyStratTemplateFields();
}

function setFieldLabel(labelId, text, inputId) {
  const label = $(labelId);
  const input = $(inputId);
  label.textContent = text;
  label.appendChild(input);
}

function applyStratTemplateFields() {
  const id = $("stratTemplate").value || "grid";
  const tpl = (state.strategyTemplates || []).find((t) => t.id === id);
  $("stratTplBlurb").textContent = tpl ? tpl.blurb : "—";
  const v = state.venue || {};
  if (id === "dca") {
    setFieldLabel("stratFieldA", "每期稳定币金额", "stratA");
    setFieldLabel("stratFieldB", "间隔秒", "stratB");
    setFieldLabel("stratFieldC", "最大轮次", "stratC");
    setFieldLabel("stratFieldD", "Base（可空）", "stratD");
    $("stratA").value = "100";
    $("stratB").value = "10";
    $("stratC").value = "12";
    $("stratD").value = v.default_base || "";
    $("stratName").placeholder = "定投示例";
  } else {
    setFieldLabel("stratFieldA", "下沿", "stratA");
    setFieldLabel("stratFieldB", "上沿", "stratB");
    setFieldLabel("stratFieldC", "格数", "stratC");
    setFieldLabel("stratFieldD", "每格 Base 量", "stratD");
    $("stratA").value = "2800";
    $("stratB").value = "3600";
    $("stratC").value = "5";
    $("stratD").value = "0.01";
    $("stratName").placeholder = "网格示例";
  }
}

function collectStratParams() {
  const id = $("stratTemplate").value || "grid";
  const v = state.venue || {};
  if (id === "dca") {
    return {
      amountStable: Number($("stratA").value),
      intervalSec: Number($("stratB").value),
      maxRounds: Number($("stratC").value),
      base: String($("stratD").value || v.default_base || ""),
      quote: v.default_quote || "USDT",
    };
  }
  return {
    lower: Number($("stratA").value),
    upper: Number($("stratB").value),
    grids: Number($("stratC").value),
    amountPerGrid: Number($("stratD").value),
    base: v.default_base || "WETH",
    quote: v.default_quote || "USDT",
  };
}

function fmtNum(n, d = 4) {
  const x = Number(n);
  if (!Number.isFinite(x)) return "—";
  return x.toFixed(d).replace(/\.?0+$/, "");
}

function renderStratPnl(rows) {
  const box = $("stratPnlBox");
  if (!box) return;
  const list = (rows || []).filter((s) => s.pnl);
  if (!list.length) {
    box.textContent = "创建策略并成交后显示累计花费、均价、浮盈";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = list
    .map((s) => {
      const p = s.pnl || {};
      const err = (s.runtime && s.runtime.lastError) || "";
      return `<div class="bal-row"><span class="asset">${s.name}<br/><span class="muted" style="font-weight:500;font-size:.75rem">${s.mode}/${s.status}${err ? " · " + err : ""}</span></span><span class="amt mono">仓=${fmtNum(p.basePos, 6)} 均价=${fmtNum(p.avgEntry, 2)} 花费=${fmtNum(p.quoteSpent, 2)} 浮盈=${fmtNum(p.unrealizedPnl, 2)} 已实现=${fmtNum(p.realizedPnl, 2)} 合计=${fmtNum(p.totalPnl, 2)}</span></div>`;
    })
    .join("");
}

function renderStrategies(rows) {
  const box = $("stratList");
  if (!box) return;
  const list = rows || [];
  renderStratPnl(list);
  if (!list.length) {
    box.textContent = "暂无策略实例 — 选择模板后点「创建策略」";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = list
    .map((s) => {
      const rt = s.runtime || {};
      const modeTag = s.mode === "live" ? "实盘" : "模拟";
      const meta = `${s.templateId} · ${modeTag} · ${s.status} · ticks=${rt.ticks || 0} fills=${rt.fills || 0}${rt.lastError ? " · err" : ""}`;
      return `<div class="bal-row" data-sid="${s.id}">
        <span class="asset">${s.name}<br/><span class="muted" style="font-weight:500;font-size:.75rem">${meta}</span></span>
        <span class="amt strat-actions">
          <button type="button" class="btn btn-ghost" data-act="start">启动</button>
          <button type="button" class="btn btn-ghost" data-act="pause">暂停</button>
          <button type="button" class="btn btn-ghost" data-act="resume">继续</button>
          <button type="button" class="btn btn-ghost" data-act="stop">停止</button>
          <button type="button" class="btn btn-ghost" data-act="tick">tick</button>
          <button type="button" class="btn btn-ghost" data-act="round">整轮</button>
          <button type="button" class="btn btn-ghost" data-act="copy">复制</button>
          <button type="button" class="btn btn-danger" data-act="del">删</button>
        </span>
      </div>`;
    })
    .join("");
  box.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const row = btn.closest("[data-sid]");
      const id = row && row.getAttribute("data-sid");
      const act = btn.getAttribute("data-act");
      if (!id) return;
      try {
        if (act === "start") {
          const target = (state.strategies || []).find((x) => x.id === id);
          if (target && target.mode === "live") {
            if (
              !confirm(
                `确认启动实盘「${target.name}」？将按行情真实下单，可能亏损本金。`
              )
            ) {
              return;
            }
          }
          const res = await window.hb.strategyStart(id);
          state.strategies = res.strategies;
          flash(
            `已启动${res.strategy.mode === "live" ? "实盘" : "模拟"}：${res.strategy.name}`,
            "ok"
          );
        } else if (act === "pause") {
          const res = await window.hb.strategyPause(id);
          state.strategies = res.strategies;
          flash(`已暂停：${res.strategy.name}`, "ok");
        } else if (act === "resume") {
          const res = await window.hb.strategyResume(id);
          state.strategies = res.strategies;
          flash(`已继续：${res.strategy.name}`, "ok");
        } else if (act === "stop") {
          const res = await window.hb.strategyStop(id);
          state.strategies = res.strategies;
          flash(`已停止：${res.strategy.name}`, "ok");
        } else if (act === "copy") {
          const res = await window.hb.strategyCopy({ id });
          state.strategies = res.strategies;
          flash(`已复制：${res.strategy.name}`, "ok");
        } else if (act === "tick" || act === "round") {
          const midRaw = String($("gridMid").value || "").trim();
          const res = await window.hb.strategyTick({
            id,
            mid: midRaw ? Number(midRaw) : undefined,
            force: true,
            fullRound: act === "round",
          });
          state.strategies = res.strategies;
          if (res.paper) state.paper = res.paper;
          if (res.trades) {
            state.trades = res.trades;
            renderTrades(res.trades);
          }
          $("stratResult").classList.remove("hidden");
          $("stratResult").textContent = JSON.stringify(
            { mid: res.mid, fills: res.fills, strategy: res.inst },
            null,
            2
          );
          flash(
            `tick 完成 · 成交 ${(res.fills && res.fills.length) || 0} 笔`,
            "ok"
          );
        } else if (act === "del") {
          if (!confirm("删除该策略实例？")) return;
          const res = await window.hb.strategyRemove(id);
          state.strategies = res.strategies;
          flash("已删除策略", "ok");
        }
        renderOverview();
      } catch (e) {
        flash(`策略操作失败：${e.message || e}`, "error");
      }
    });
  });
}

$("stratTemplate").addEventListener("change", applyStratTemplateFields);

$("btnStratCreate").addEventListener("click", async () => {
  try {
    const mode = $("stratMode").value || "paper";
    if (mode === "live") {
      if (!$("stratLiveAck").checked) {
        flash("创建实盘前请勾选风险确认", "error");
        return;
      }
      if (
        !confirm(
          "确认创建【实盘】策略？启动后将按参数用真金下单（币安或链上），可能亏损。"
        )
      ) {
        return;
      }
    }
    const res = await window.hb.strategyCreate({
      templateId: $("stratTemplate").value,
      name: $("stratName").value || undefined,
      params: collectStratParams(),
      mode,
      liveAck: mode === "live" && $("stratLiveAck").checked,
    });
    state.strategies = res.strategies;
    $("stratResult").classList.remove("hidden");
    $("stratResult").textContent = JSON.stringify(res.strategy, null, 2);
    flash(
      `已创建${mode === "live" ? "实盘" : "模拟"}策略：${res.strategy.name}`,
      "ok"
    );
    renderOverview();
  } catch (e) {
    flash(`创建策略失败：${e.message || e}`, "error");
  }
});

$("btnStratRefresh").addEventListener("click", async () => {
  try {
    const res = await window.hb.strategyList();
    state.strategies = res.strategies;
    if (res.paper) state.paper = res.paper;
    renderOverview();
    flash("策略列表已刷新", "ok");
  } catch (e) {
    flash(`刷新失败：${e.message || e}`, "error");
  }
});

// light polling while any strategy running
setInterval(async () => {
  try {
    if (!state || !state.strategies) return;
    if (!state.strategies.some((s) => s.status === "running")) return;
    const res = await window.hb.strategyList();
    state.strategies = res.strategies;
    if (res.paper) state.paper = res.paper;
    if (state.venue && state.venue.venue_kind === "dex") {
      renderOverview();
    }
    const tr = await window.hb.listTrades();
    state.trades = tr.trades;
    renderTrades(tr.trades || []);
  } catch {
    /* ignore */
  }
}, 6000);

reload().catch((e) => flash(`启动失败：${e.message || e}`, "error"));
