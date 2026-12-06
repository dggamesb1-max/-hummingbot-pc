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
  if (name === "health") refreshHealth();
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
  if ($("depNativeLabel")) $("depNativeLabel").textContent = v.native_symbol;
  if ($("depStableLabel")) $("depStableLabel").textContent = v.default_quote;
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
    renderDepositKinds();
    const hasActive = Boolean(state.wallet && state.wallet.address);
    $("dexHasWallet").classList.toggle("hidden", !hasActive);
    const gwBound = hasActive && Number(state.wallet.gateway_bound);
    if ($("gwRebindHint")) {
      $("gwRebindHint").classList.toggle("hidden", !hasActive || Boolean(gwBound));
    }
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
  syncDepPosBar();
}

function syncDepPosBar() {
  const nativeEl = $("depNative");
  const stableEl = $("depStable");
  if (!nativeEl || !stableEl) return;
  const native =
    $("ovNative") && $("ovNative").textContent
      ? $("ovNative").textContent
      : state._balNative != null && state._balNative !== ""
        ? String(state._balNative)
        : "—";
  const stable =
    $("ovStable") && $("ovStable").textContent
      ? $("ovStable").textContent
      : state._balStable != null && state._balStable !== ""
        ? String(state._balStable)
        : "—";
  nativeEl.textContent = native;
  stableEl.textContent = stable;
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortAddr(addr) {
  const s = String(addr || "");
  if (s.length <= 16) return s;
  return `${s.slice(0, 8)}…${s.slice(-6)}`;
}

function selectedDepositVenue(kind) {
  const list = (state.venuesDex || []).filter((v) => v.wallet_kind === kind);
  if (!list.length) return null;
  if (!state._depositNet) state._depositNet = {};
  const curId = state._depositNet[kind];
  return list.find((v) => v.id === curId) || list[0];
}

function renderDepositKinds() {
  const box = $("depositKindList");
  const noEvm = $("dexNoWallet");
  if (!box) return;
  const wallets = state.wallets || {};
  const slots = state.walletSlots || {};
  const evmW = wallets.evm || null;
  if (noEvm) noEvm.classList.toggle("hidden", Boolean(evmW));
  const cdDays =
    state.custodyAddCooldownDays != null
      ? Number(state.custodyAddCooldownDays)
      : 7;
  if ($("depositDexNote")) {
    $("depositDexNote").textContent =
      cdDays <= 0
        ? "EVM / Sol 各一块。添加冷却已关闭（0 天）。设为主后须重绑 Gateway。"
        : `EVM / Sol 各一块。添加过渡地址冷却 ${cdDays} 天（开发面板可改为 0）。设为主后须重绑 Gateway。`;
  }
  const kinds = [
    {
      id: "evm",
      title: "EVM 托管",
      note: "BSC / ETH / Base 同址 · 主 1 + 过渡 ≤ 4",
    },
    {
      id: "solana",
      title: "Solana 托管",
      note: "独立 Sol 地址 · 主 1 + 过渡 ≤ 4",
    },
  ];
  box.innerHTML = kinds
    .map((k) => {
      const sum = slots[k.id] || {};
      const main = (sum.main && sum.main.address) || (wallets[k.id] && wallets[k.id].address);
      const list = sum.slots || [];
      const nets = (state.venuesDex || []).filter((v) => v.wallet_kind === k.id);
      const sel = selectedDepositVenue(k.id) || nets[0];
      if (sel) {
        if (!state._depositNet) state._depositNet = {};
        state._depositNet[k.id] = sel.id;
      }
      const cd = Number(sum.cooldown_left_days || 0);
      const canAdd = Boolean(sum.can_add);
      let addBtn = "";
      if (!main) {
        addBtn = `<button type="button" class="btn btn-primary btn-sm" data-create-wallet="${k.id}">生成主地址</button>`;
      } else {
        const titleAttr =
          cd > 0
            ? `添加冷却中 · 约 ${cd} 天（配置 ${sum.cooldown_days ?? cdDays} 天）`
            : "添加过渡地址";
        addBtn = `<button type="button" class="btn btn-primary btn-sm" data-add-wallet="${k.id}" ${
          canAdd ? "" : "disabled"
        } title="${escHtml(titleAttr)}">添加新地址</button>`;
        if (cd > 0) {
          addBtn += `<span class="muted-sm">冷却约 ${cd} 天</span>`;
        }
      }
      const tabs = nets
        .map((n) => {
          const active = sel && n.id === sel.id ? "active" : "";
          return `<button type="button" class="kind-net-tab ${active}" data-deposit-net="${k.id}" data-venue-id="${escHtml(n.id)}">${escHtml(
            String(n.chain_tag || "").toUpperCase()
          )}</button>`;
        })
        .join("");
      let depositBody = "";
      if (!main) {
        depositBody = `<p class="hint" style="margin:0">尚未开通。点右上角生成主地址。</p>`;
      } else {
        const addr = escHtml(main);
        const hint = escHtml((sel && sel.deposit_hint) || "");
        const tag = escHtml(String((sel && sel.chain_tag) || k.id).toUpperCase());
        const qrTitle = `${k.title} · ${tag}`;
        const shared =
          k.id === "evm" ? `<span class="muted-sm"> · EVM 同址</span>` : "";
        depositBody = `<div class="kind-deposit-body">
          <img class="chain-card-qr qr-pending" alt="${tag} 充值二维码"
            data-qr-addr="${addr}" data-qr-title="${escHtml(qrTitle)}" data-qr-hint="${hint}" />
          <div>
            <div class="muted-sm">${escHtml((sel && sel.label) || k.title)} · ${tag}</div>
            <div class="chain-card-addr mono">${addr}${shared}</div>
            <p class="chain-card-hint">${hint}</p>
            <div class="chain-card-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-copy-addr="${addr}">复制</button>
              <button type="button" class="btn btn-primary btn-sm" data-show-qr="${addr}" data-qr-title="${escHtml(qrTitle)}" data-qr-hint="${hint}">放大扫码</button>
            </div>
          </div>
        </div>`;
      }
      const rows = list.length
        ? list
            .map((s) => {
              const isMain = Number(s.is_main) === 1;
              const badge = isMain
                ? `<span class="slot-badge main">主</span>`
                : `<span class="slot-badge grace">过渡</span>`;
              const rawAddr = String(s.address || "");
              const addr = escHtml(rawAddr);
              const created = escHtml(
                String(s.created_at || "").slice(0, 16).replace("T", " ")
              );
              const wid = Number(s.id);
              const menuItems = [
                `<button type="button" class="btn btn-ghost btn-sm" data-copy-addr="${addr}">复制地址</button>`,
                `<button type="button" class="btn btn-ghost btn-sm" data-show-qr="${addr}" data-qr-title="${escHtml(k.title)}" data-qr-hint="${isMain ? "主地址" : "过渡地址"}">扫码</button>`,
                `<button type="button" class="btn btn-ghost btn-sm" data-export-key="${wid}" data-export-addr="${addr}">导出私钥</button>`,
              ];
              if (!isMain) {
                menuItems.push(
                  `<button type="button" class="btn btn-primary btn-sm" data-set-main="${wid}">设为主</button>`
                );
                menuItems.push(
                  `<button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-retire-wallet="${wid}" data-retire-addr="${addr}">删除</button>`
                );
              }
              return `<tr>
                <td>${badge}</td>
                <td class="mono" title="${addr}">${escHtml(shortAddr(rawAddr))}</td>
                <td class="muted-sm">${created || "—"}</td>
                <td>
                  <details class="slot-menu">
                    <summary>⋯</summary>
                    <div class="slot-menu-body">${menuItems.join("")}</div>
                  </details>
                </td>
              </tr>`;
            })
            .join("")
        : `<tr><td colspan="4" class="muted-sm">暂无地址</td></tr>`;
      return `<div class="kind-block" data-kind="${k.id}">
        <div class="kind-block-head">
          <div>
            <div class="kind-block-title">${escHtml(k.title)}</div>
            <p class="hint" style="margin:0.15rem 0 0">${escHtml(k.note)} · 过渡 ${sum.grace_count || 0}/${sum.max_grace || 4}</p>
          </div>
          <div class="slot-actions">${addBtn}</div>
        </div>
        ${nets.length > 1 ? `<div class="kind-net-tabs">${tabs}</div>` : ""}
        ${depositBody}
        <div class="kind-slots">
          <div class="kind-slots-head"><strong class="muted-sm">地址槽位</strong></div>
          <table class="slot-table">
            <thead><tr><th>状态</th><th>地址</th><th>时间</th><th>操作</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
    })
    .join("");
  void fillDepositQrs();
}

async function fillDepositQrs() {
  const QR = window.QRCode;
  if (!QR || typeof QR.toDataURL !== "function") return;
  const imgs = document.querySelectorAll("img[data-qr-addr]");
  for (const img of imgs) {
    const addr = img.getAttribute("data-qr-addr") || "";
    if (!addr) continue;
    try {
      const url = await QR.toDataURL(addr, {
        width: 160,
        margin: 1,
        errorCorrectionLevel: "M",
        color: { dark: "#04140d", light: "#ffffff" },
      });
      img.src = url;
      img.classList.remove("qr-pending");
      img.dataset.qrDataUrl = url;
    } catch {
      img.alt = "二维码生成失败";
    }
  }
}

function openQrModal({ title, addr, hint, dataUrl }) {
  const modal = $("qrModal");
  if (!modal) return;
  $("qrModalTitle").textContent = title || "扫码充值";
  $("qrModalAddr").textContent = addr || "";
  $("qrModalHint").textContent = hint || "请确认网络与地址一致后再转账。";
  const img = $("qrModalImg");
  if (dataUrl) {
    img.src = dataUrl;
  } else if (window.QRCode && addr) {
    img.src = "";
    window.QRCode.toDataURL(addr, {
      width: 280,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#04140d", light: "#ffffff" },
    }).then((url) => {
      img.src = url;
    });
  }
  modal.dataset.addr = addr || "";
  modal.classList.remove("hidden");
}

function closeQrModal() {
  const modal = $("qrModal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.dataset.addr = "";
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
  syncDepPosBar();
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
  if ($("devCustodyCooldown")) {
    const cd =
      state && state.custodyAddCooldownDays != null
        ? Number(state.custodyAddCooldownDays)
        : 7;
    $("devCustodyCooldown").value = String(Number.isFinite(cd) ? cd : 7);
  }
  const cdLabel =
    state && state.custodyAddCooldownDays != null
      ? Number(state.custodyAddCooldownDays)
      : 7;
  $("devPanelStatus").textContent = paperOn
    ? `模拟盘已开 · 基础币 ${$("devPaperEth").value} / 稳定币 ${$("devPaperStable").value} · 添加冷却 ${cdLabel} 天`
    : `模拟盘未启用 · 添加冷却 ${cdLabel} 天`;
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
    if ($("devCustodyCooldown") && window.hb.setCustodyCooldown) {
      const days = Number($("devCustodyCooldown").value);
      const cdRes = await window.hb.setCustodyCooldown({
        days: Number.isFinite(days) ? days : 7,
      });
      if (state) {
        state.custodyAddCooldownDays = cdRes.custodyAddCooldownDays;
        if (cdRes.walletSlots) state.walletSlots = cdRes.walletSlots;
      }
    }
    if (state && state.venue && state.venue.venue_kind === "dex") {
      renderOverview();
    }
  } catch (e) {
    flash(`保存开发选项失败：${e.message || e}`, "error");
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
  const prevDepositNet = state && state._depositNet;
  const prevBt = state && state.lastBacktest;
  const prevCmp = state && state.stratCompare;
  state = await window.hb.bootstrap();
  state.wallets = state.wallets || { evm: null, solana: null };
  state.walletSlots = state.walletSlots || { evm: null, solana: null };
  if (state.custodyAddCooldownDays == null) state.custodyAddCooldownDays = 7;
  if (prevLastDex) state._lastDexId = prevLastDex;
  if (prevDepositNet) state._depositNet = prevDepositNet;
  if (prevBt) state.lastBacktest = prevBt;
  if (prevCmp) state.stratCompare = prevCmp;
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
    loadTelegramForm();
    loadFeeTierForm();
    refreshCompare(
      state.strategies && state.strategies[0] && state.strategies[0].id
    );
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
if ($("btnDepPosRefresh")) {
  $("btnDepPosRefresh").addEventListener("click", refreshBalances);
}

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

function applyCustodyBundle(res) {
  if (!res) return;
  if (res.wallets) state.wallets = res.wallets;
  if (res.walletSlots) state.walletSlots = res.walletSlots;
  if (res.wallet) state.wallet = res.wallet;
}

async function createCustodyWallet(walletKind) {
  const kind = walletKind === "solana" ? "solana" : "evm";
  try {
    const res = await window.hb.createWallet({ walletKind: kind });
    applyCustodyBundle(res);
    await reload();
    flash(
      kind === "solana" ? "已生成 Solana 主地址" : "已生成 EVM 主地址（BSC/ETH/Base 共用）",
      "ok"
    );
  } catch (e) {
    flash(`生成失败：${e.message || e}`, "error");
  }
}

async function addCustodyWallet(walletKind) {
  const kind = walletKind === "solana" ? "solana" : "evm";
  if (
    !confirm(
      kind === "solana"
        ? "确认添加 Solana 新地址？\n将进入「过渡」槽，不会自动改主。"
        : "确认添加 EVM 新地址？\n将进入「过渡」槽（不自动改主）。\n过渡满 4 个时，最旧过渡会停用。"
    )
  ) {
    return;
  }
  try {
    const res = await window.hb.addWallet({ walletKind: kind });
    applyCustodyBundle(res);
    await reload();
    flash(`已添加过渡地址：${res.new_address || ""}`, "ok");
  } catch (e) {
    flash(`添加失败：${e.message || e}`, "error");
  }
}

async function setMainCustodyWallet(walletId) {
  if (
    !confirm(
      "确认设为主地址？\n旧主地址将变为过渡（仍可收款）。\nGateway 绑定会清除，需重新绑定后才能交易。"
    )
  ) {
    return;
  }
  try {
    const res = await window.hb.setMainWallet({ walletId: Number(walletId) });
    applyCustodyBundle(res);
    await reload();
    flash(res.message || "已切换主地址，请重绑 Gateway", "ok");
    setTab("deposit");
  } catch (e) {
    flash(`设为主失败：${e.message || e}`, "error");
  }
}

$("btnCreateWallet").addEventListener("click", async () => {
  const kind = $("btnCreateWallet").dataset.kind || "evm";
  await createCustodyWallet(kind);
});

async function copyText(addr) {
  try {
    await navigator.clipboard.writeText(addr);
    flash("地址已复制", "ok");
  } catch {
    flash(addr, "ok");
  }
}

async function retireCustodyWallet(walletId, addr) {
  const tip = addr || String(walletId);
  if (
    !confirm(
      `确认删除（停用）该过渡地址？\n${tip}\n\n主地址不可删。停用后不再出现在槽位列表中。`
    )
  ) {
    return;
  }
  try {
    const res = await window.hb.retireWallet({ walletId: Number(walletId) });
    applyCustodyBundle(res);
    await reload();
    flash(res.message || "已停用过渡地址", "ok");
  } catch (e) {
    flash(`删除失败：${e.message || e}`, "error");
  }
}

function closeExportKeyModal() {
  const modal = $("exportKeyModal");
  if (!modal) return;
  modal.classList.add("hidden");
  modal.dataset.walletId = "";
  modal.dataset.addr = "";
  modal.dataset.priv = "";
  if ($("exportKeyAck")) $("exportKeyAck").checked = false;
  if ($("exportKeyPriv")) $("exportKeyPriv").textContent = "—";
  if ($("exportKeyErr")) $("exportKeyErr").textContent = "";
  if ($("exportKeyStepConfirm")) $("exportKeyStepConfirm").classList.remove("hidden");
  if ($("exportKeyStepReveal")) $("exportKeyStepReveal").classList.add("hidden");
}

function openExportKeyModal(walletId, addr) {
  const modal = $("exportKeyModal");
  if (!modal) return;
  closeExportKeyModal();
  modal.dataset.walletId = String(walletId);
  modal.dataset.addr = String(addr || "");
  $("exportKeyAddr").textContent = addr || "—";
  modal.classList.remove("hidden");
}

async function revealExportKey() {
  const modal = $("exportKeyModal");
  if (!modal) return;
  const walletId = Number(modal.dataset.walletId || 0);
  const ack = $("exportKeyAck") && $("exportKeyAck").checked;
  $("exportKeyErr").textContent = "";
  if (!ack) {
    $("exportKeyErr").textContent = "请先勾选风险确认";
    return;
  }
  try {
    const res = await window.hb.exportWalletKey({ walletId });
    modal.dataset.priv = res.privateKey || "";
    $("exportKeyPriv").textContent = res.privateKey || "—";
    $("exportKeyStepConfirm").classList.add("hidden");
    $("exportKeyStepReveal").classList.remove("hidden");
  } catch (e) {
    $("exportKeyErr").textContent = String(e.message || e);
  }
}

async function onDepositActionClick(ev) {
  const t = ev.target;
  if (!(t instanceof HTMLElement)) return;
  const netKind = t.getAttribute("data-deposit-net");
  const venueId = t.getAttribute("data-venue-id");
  if (netKind && venueId) {
    if (!state._depositNet) state._depositNet = {};
    state._depositNet[netKind] = venueId;
    renderDepositKinds();
    return;
  }
  const createKind = t.getAttribute("data-create-wallet");
  if (createKind) {
    await createCustodyWallet(createKind);
    return;
  }
  const addKind = t.getAttribute("data-add-wallet");
  if (addKind) {
    if (t.hasAttribute("disabled") || t.disabled) {
      flash(t.getAttribute("title") || "添加冷却中", "error");
      return;
    }
    await addCustodyWallet(addKind);
    return;
  }
  const setMainId = t.getAttribute("data-set-main");
  if (setMainId) {
    await setMainCustodyWallet(setMainId);
    return;
  }
  const retireId = t.getAttribute("data-retire-wallet");
  if (retireId) {
    await retireCustodyWallet(
      retireId,
      t.getAttribute("data-retire-addr") || ""
    );
    return;
  }
  const exportId = t.getAttribute("data-export-key");
  if (exportId) {
    openExportKeyModal(exportId, t.getAttribute("data-export-addr") || "");
    return;
  }
  const copyAddr = t.getAttribute("data-copy-addr");
  if (copyAddr) {
    await copyText(copyAddr);
    return;
  }
  const showQr = t.getAttribute("data-show-qr");
  if (showQr) {
    openQrModal({
      title: t.getAttribute("data-qr-title") || "扫码充值",
      addr: showQr,
      hint: t.getAttribute("data-qr-hint") || "",
    });
    return;
  }
  if (t.matches("img[data-qr-addr]")) {
    openQrModal({
      title: t.getAttribute("data-qr-title") || "扫码充值",
      addr: t.getAttribute("data-qr-addr") || "",
      hint: t.getAttribute("data-qr-hint") || "",
      dataUrl: t.dataset.qrDataUrl || t.getAttribute("src") || "",
    });
  }
}

const depositKindList = $("depositKindList");
if (depositKindList) {
  depositKindList.addEventListener("click", onDepositActionClick);
  // only one ⋯ menu open
  depositKindList.addEventListener("toggle", (ev) => {
    const el = ev.target;
    if (!(el instanceof HTMLDetailsElement) || !el.classList.contains("slot-menu")) {
      return;
    }
    if (!el.open) return;
    depositKindList.querySelectorAll("details.slot-menu[open]").forEach((d) => {
      if (d !== el) d.open = false;
    });
  });
}

const exportKeyModal = $("exportKeyModal");
if (exportKeyModal) {
  exportKeyModal.addEventListener("click", async (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.getAttribute("data-export-close")) {
      closeExportKeyModal();
      return;
    }
    if (t.id === "btnExportKeyReveal") {
      await revealExportKey();
      return;
    }
    if (t.id === "btnExportKeyCopy") {
      const priv = exportKeyModal.dataset.priv || $("exportKeyPriv").textContent || "";
      if (priv && priv !== "—") await copyText(priv);
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !exportKeyModal.classList.contains("hidden")) {
      closeExportKeyModal();
    }
  });
}

const qrModal = $("qrModal");
if (qrModal) {
  qrModal.addEventListener("click", async (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.getAttribute("data-qr-close")) {
      closeQrModal();
      return;
    }
    if (t.id === "qrModalCopy") {
      const addr = qrModal.dataset.addr || $("qrModalAddr").textContent || "";
      if (addr) await copyText(addr);
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !qrModal.classList.contains("hidden")) {
      closeQrModal();
    }
  });
}

async function bindGw() {
  try {
    const res = await window.hb.bindGateway();
    applyCustodyBundle(res);
    await reload();
    flash("已绑定当前主地址到 Gateway", "ok");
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
  refreshStratFeeHint();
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
  const risk = (tpl && tpl.defaultRisk) || {};
  if ($("riskMaxNotional"))
    $("riskMaxNotional").value =
      risk.maxNotionalPerOrder != null ? risk.maxNotionalPerOrder : 50;
  if ($("riskMaxOrders"))
    $("riskMaxOrders").value =
      risk.maxOrdersPerDay != null ? risk.maxOrdersPerDay : 80;
  if ($("riskMaxBase"))
    $("riskMaxBase").value =
      risk.maxBaseHold != null ? risk.maxBaseHold : 0.5;
  if ($("riskMaxDaily"))
    $("riskMaxDaily").value =
      risk.maxDailyLossStable != null ? risk.maxDailyLossStable : 200;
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

function collectStratRisk() {
  return {
    maxNotionalPerOrder: Number(
      ($("riskMaxNotional") && $("riskMaxNotional").value) || 0
    ),
    maxOrdersPerDay: Number(
      ($("riskMaxOrders") && $("riskMaxOrders").value) || 0
    ),
    maxBaseHold: Number(($("riskMaxBase") && $("riskMaxBase").value) || 0),
    maxDailyLossStable: Number(
      ($("riskMaxDaily") && $("riskMaxDaily").value) || 0
    ),
  };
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
    orderType:
      ($("stratOrderType") && $("stratOrderType").value) || "limit",
  };
}

function fmtNum(n, d = 4) {
  const x = Number(n);
  if (!Number.isFinite(x)) return "—";
  return x.toFixed(d).replace(/\.?0+$/, "");
}

function renderStratAlerts(alerts) {
  const box = $("stratAlertBar");
  if (!box) return;
  const list = alerts || state.stratAlerts || [];
  if (!list.length) {
    box.textContent = "暂无告警（破位 / 长时间无成交会显示在这里）";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const top = list.slice(0, 3);
  box.innerHTML = top
    .map((a) => {
      const ts = String(a.ts || "").replace("T", " ").slice(0, 19);
      const name = a.strategyName ? `${escHtml(a.strategyName)} · ` : "";
      const cls =
        a.type === "breakout" || a.type === "bad"
          ? "health-bad"
          : a.type === "idle" || a.type === "warn"
            ? "health-warn"
            : "health-ok";
      return `<div class="${cls}">${escHtml(ts)} · ${name}${escHtml(a.message || "")}</div>`;
    })
    .join("");
}

async function refreshStratAlerts() {
  try {
    const res = await window.hb.strategyAlerts({ limit: 20 });
    state.stratAlerts = res.alerts || [];
    renderStratAlerts(state.stratAlerts);
    const newest = state.stratAlerts[0];
    if (
      newest &&
      newest.ts &&
      state._lastAlertTs !== newest.ts &&
      (newest.type === "breakout" || newest.type === "idle")
    ) {
      state._lastAlertTs = newest.ts;
      if (window.Notification && Notification.permission === "granted") {
        new Notification("HummingbotPC 策略告警", {
          body: `${newest.strategyName || ""} ${newest.message || ""}`.trim(),
        });
      } else if (
        window.Notification &&
        Notification.permission !== "denied"
      ) {
        Notification.requestPermission().catch(() => {});
      }
    }
  } catch {
    /* ignore */
  }
}

function renderStratSummary(summary, rows) {
  const box = $("stratSummaryBar");
  if (!box) return;
  const s = summary || state.stratSummary || {};
  const list = rows || state.strategies || [];
  if (!list.length) {
    box.textContent = "近24h / 7d 净利将在成交后显示";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const day = fmtNum(s.dayNet, 2);
  const week = fmtNum(s.weekNet, 2);
  const total = fmtNum(s.totalPnl, 2);
  const fees = fmtNum(s.feesPaid, 4);
  box.innerHTML = `组合 · 近24h净利 <strong class="mono">${day}</strong>（费 ${fmtNum(s.dayFees, 4)}） · 近7d <strong class="mono">${week}</strong>（费 ${fmtNum(s.weekFees, 4)}） · 合计浮+已实现 <strong class="mono">${total}</strong> · 累计手续费 <strong class="mono">${fees}</strong>`;
}

function renderBacktestCard(result) {
  const box = $("stratBacktestCard");
  if (!box) return;
  const r = result || state.lastBacktest;
  if (!r) {
    box.textContent = "回测结论将显示在这里（含最大回撤）";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const vClass =
    r.verdict === "positive"
      ? "bt-verdict-positive"
      : r.verdict === "negative"
        ? "bt-verdict-negative"
        : "bt-verdict-neutral";
  const pair = `${r.base || "?"}/${r.quote || "?"} · ${r.interval || "1h"}×${r.candles || r.limit || "—"}`;
  box.innerHTML = `<div><span class="${vClass}">${escHtml(r.verdictText || "已回测")}</span></div>
    <div class="mono" style="margin-top:.35rem">${escHtml(pair)} · 区间[${fmtNum(r.lower, 2)},${fmtNum(r.upper, 2)}]×${r.grids || "—"}格</div>
    <div class="mono" style="margin-top:.25rem">现金口径 <strong>${fmtNum(r.cashPnl, 2)}</strong> · 手续费 ${fmtNum(r.feesPaid, 4)} · 成交 ${r.fills || 0} · 轮次≈${r.cycles || 0}</div>
    <div class="mono" style="margin-top:.25rem">最大回撤 <strong>${fmtNum(r.maxDrawdown, 2)}</strong>（${fmtNum(r.maxDrawdownPct, 2)}%）</div>
    <div class="hint" style="margin:.35rem 0 0">${escHtml(r.note || "")}</div>`;
}

function renderScanCard(scan) {
  const box = $("stratScanCard");
  if (!box) return;
  const s = scan || state.lastScan;
  if (!s || !s.best) {
    box.textContent = "参数扫描结果将显示在这里";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const b = s.best;
  const top = (s.results || []).slice(0, 5);
  box.innerHTML = `<div><strong>扫描最优</strong> · 格数 ${b.grids} · 宽度×${b.widthScale} · 区间[${fmtNum(b.lower, 2)},${fmtNum(b.upper, 2)}]</div>
    <div class="mono" style="margin-top:.25rem">现金 ${fmtNum(b.cashPnl, 2)} · 回撤 ${fmtNum(b.maxDrawdownPct, 2)}% · 成交 ${b.fills} · score ${fmtNum(b.score, 2)}</div>
    <div class="hint" style="margin:.35rem 0 0">${escHtml(s.note || "")}</div>
    <div class="mono" style="margin-top:.45rem;font-size:.8rem">${top
      .map(
        (r, i) =>
          `#${i + 1} g=${r.grids} w×${r.widthScale} 现金=${fmtNum(r.cashPnl, 2)} DD=${fmtNum(r.maxDrawdownPct, 1)}%`
      )
      .join("<br/>")}</div>`;
}

function renderDurability(health) {
  const box = $("durabilityCard");
  if (!box) return;
  const rows = (health && health.durability) || [];
  const tiers = (health && health.feeTiers) || {};
  if (!rows.length) {
    box.textContent = "暂无耐久台账（启动策略后刷新）";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const feeLine = `费率档 maker ${fmtNum(tiers.makerBps, 1)} / taker ${fmtNum(tiers.takerBps, 1)} · 限价按 ${escHtml(tiers.limitAs || "maker")}`;
  box.innerHTML =
    `<div class="muted" style="margin-bottom:.4rem">${feeLine}</div>` +
    rows
      .map((d) => {
        const last = (d.dayLedger || []).slice(-3);
        const ledger =
          last.length > 0
            ? last
                .map(
                  (x) =>
                    `${x.day}: 成交${x.fills || 0}/拒${x.rejects || 0}/对账败${x.reconcileFails || 0}`
                )
                .join(" · ")
            : "无日台账";
        return `<div class="bal-row"><span class="asset">${escHtml(d.name)}<br/><span class="muted" style="font-size:.75rem">${d.mode}/${d.status} · 运行 ${fmtNum(d.uptimeHours, 1)}h</span></span><span class="amt mono">tick ${d.ticksOk || 0}/${d.ticksFail || 0} · 拒单 ${d.rejectCount || 0}(连${d.consecRejects || 0}) · 对账败 ${d.reconcileFailCount || 0} · 自愈暂停 ${d.healPauseCount || 0}<br/><span class="muted" style="font-size:.75rem">${escHtml(ledger)}</span></span></div>`;
      })
      .join("");
}

function renderHealth(health) {
  const sum = $("healthSummary");
  const table = $("healthTable");
  if (!sum || !table) return;
  const h = health || state.health;
  if (!h) {
    sum.textContent = "点击刷新查看";
    sum.classList.add("muted");
    table.textContent = "暂无数据";
    table.classList.add("muted");
    renderDurability(null);
    return;
  }
  sum.classList.remove("muted");
  const feed = h.fillFeed || {};
  const feedTxt = feed.ok
    ? `成交推送 ON`
    : `成交推送 REST${feed.detail ? " · " + String(feed.detail).slice(0, 40) : ""}`;
  sum.innerHTML = `更新 ${escHtml(String(h.ts || "").replace("T", " ").slice(0, 19))} · 运行中 <strong>${h.running || 0}</strong> · 策略 ${(h.strategies || []).length} · ${escHtml(feedTxt)}`;
  renderDurability(h);
  const rows = h.strategies || [];
  if (!rows.length) {
    table.textContent = "暂无策略";
    table.classList.add("muted");
    return;
  }
  table.classList.remove("muted");
  table.innerHTML = rows
    .map((s) => {
      const ex =
        s.openExchange == null
          ? "—"
          : s.openExchange < 0
            ? "?"
            : String(s.openExchange);
      const bad =
        s.mismatch ||
        s.consecFails > 0 ||
        s.consecRejects > 0 ||
        s.linkOk === false ||
        s.offlinePaused ||
        s.lastError;
      const cls = bad ? "health-bad" : "health-ok";
      const link =
        s.linkOk === false || s.offlinePaused
          ? ` · 链路DOWN×${s.consecOffline || 0}`
          : " · 链路OK";
      return `<div class="bal-row"><span class="asset">${escHtml(s.name)}<br/><span class="muted" style="font-size:.75rem">${s.mode}/${s.status}/${s.orderType || ""}</span></span><span class="amt mono ${cls}">挂单 L${s.openLocal}/X${ex}${s.mismatch ? " ⚠不一致" : ""} · 成交${s.fills || 0} · 拒${s.rejectCount || 0} · 空闲${fmtNum(s.idleHours, 1)}h · 失败连${s.consecFails || 0}${link}${s.lastError ? "<br/>" + escHtml(s.lastError) : ""}</span></div>`;
    })
    .join("");
}

async function refreshHealth() {
  try {
    const res = await window.hb.strategyHealth();
    state.health = res.health;
    renderHealth(state.health);
  } catch (e) {
    flash(`健康刷新失败：${e.message || e}`, "error");
  }
}

function renderCompareCard(compare) {
  const box = $("stratCompareCard");
  if (!box) return;
  const c = compare || state.stratCompare;
  const bt = (c && c.backtest) || state.lastBacktest;
  if (!bt) {
    box.textContent = "回测 vs 实盘对照将在回测或刷新后显示";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  const live = (c && c.live) || null;
  const port = (c && c.portfolio) || state.stratSummary || {};
  const liveLine = live
    ? `策略「${escHtml(live.name || live.id)}」· 24h ${fmtNum(live.dayNet, 2)} · 7d ${fmtNum(live.weekNet, 2)} · 现金 ${fmtNum(live.cashPnl, 2)} · 成交 ${live.fills || 0}`
    : `组合实盘 · 24h ${fmtNum(port.dayNet, 2)} · 7d ${fmtNum(port.weekNet, 2)} · 合计 ${fmtNum(port.totalPnl, 2)}`;
  box.innerHTML = `<div><strong>对照</strong> · 回测为历史粗估；实盘为成交流水净利</div>
    <div class="mono" style="margin-top:.35rem">回测 · 现金 ${fmtNum(bt.cashPnl, 2)} · 回撤 ${fmtNum(bt.maxDrawdownPct, 2)}% · 成交 ${bt.fills || 0}</div>
    <div class="mono" style="margin-top:.25rem">${liveLine}</div>`;
}

async function refreshCompare(strategyId) {
  try {
    const res = await window.hb.strategyCompare({ strategyId });
    state.stratCompare = res.compare;
    if (res.lastBacktest) state.lastBacktest = res.lastBacktest;
    renderBacktestCard(state.lastBacktest);
    renderCompareCard(state.stratCompare);
  } catch {
    /* ignore */
  }
}

async function loadTelegramForm() {
  try {
    const res = await window.hb.telegramGet();
    const c = res.config || {};
    if ($("tgEnabled")) $("tgEnabled").checked = Boolean(c.enabled);
    if ($("tgToken")) $("tgToken").value = c.botToken || "";
    if ($("tgChat")) $("tgChat").value = c.chatId || "";
  } catch {
    /* ignore */
  }
}

async function loadFeeTierForm() {
  try {
    const res = await window.hb.feeTiersGet();
    const t = res.tiers || {};
    if ($("feeMaker")) $("feeMaker").value = t.makerBps != null ? t.makerBps : 10;
    if ($("feeTaker")) $("feeTaker").value = t.takerBps != null ? t.takerBps : 10;
    if ($("feeLimitAs")) $("feeLimitAs").value = t.limitAs || "maker";
  } catch {
    /* ignore */
  }
}

function renderStratFills(fills, title) {
  const box = $("stratFillsBox");
  if (!box) return;
  const list = fills || [];
  if (!list.length) {
    box.textContent = title || "暂无策略成交";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = list
    .map((f) => {
      const ts = String(f.ts || "").replace("T", " ").slice(0, 19);
      const oid = f.orderId ? String(f.orderId).slice(0, 18) : "—";
      return `<div class="bal-row"><span class="asset mono">${escHtml(ts)} · ${escHtml(f.side || "")}<br/><span class="muted" style="font-weight:500;font-size:.75rem">单号 ${escHtml(oid)}</span></span><span class="amt mono">px=${fmtNum(f.price, 4)} amt=${fmtNum(f.amount, 6)} 报价流=${fmtNum(f.quoteFlow, 4)} 费=${fmtNum(f.feeQuote, 4)} 已实现Δ=${fmtNum(f.realizedDelta, 4)}</span></div>`;
    })
    .join("");
}

function renderStratPnl(rows) {
  const box = $("stratPnlBox");
  if (!box) return;
  const any = (rows || []).filter((s) => s.pnl);
  if (!any.length) {
    box.textContent = "创建策略并成交后显示花费、手续费、浮盈";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = any
    .map((s) => {
      const p = s.pnl || {};
      const h = s.health || {};
      const err = (s.runtime && s.runtime.lastError) || "";
      const hClass =
        h.level === "bad"
          ? "health-bad"
          : h.level === "warn"
            ? "health-warn"
            : "health-ok";
      return `<div class="bal-row"><span class="asset">${escHtml(s.name)}<br/><span class="muted" style="font-weight:500;font-size:.75rem">${s.mode}/${s.status}${err ? " · " + escHtml(err) : ""}</span><br/><span class="${hClass}" style="font-size:.78rem">${escHtml(h.text || "")}</span></span><span class="amt mono">仓=${fmtNum(p.basePos, 6)} 均价=${fmtNum(p.avgEntry, 2)} 花费=${fmtNum(p.quoteSpent, 2)} 回笼=${fmtNum(p.quoteRecv, 2)} 手续费=${fmtNum(p.feesPaid, 4)} 浮盈=${fmtNum(p.unrealizedPnl, 2)} 已实现=${fmtNum(p.realizedPnl, 2)} 合计=${fmtNum(p.totalPnl, 2)} 现金=${fmtNum(p.cashPnl, 2)} · 24h=${fmtNum(p.dayNet, 2)} / 7d=${fmtNum(p.weekNet, 2)}</span></div>`;
    })
    .join("");
}

async function refreshStratFeeHint() {
  const hint = $("stratFeeHint");
  if (!hint) return;
  const id = $("stratTemplate") && $("stratTemplate").value;
  if (id !== "grid") {
    hint.textContent = "定投无格距校验；实盘请控制单期金额。";
    hint.style.color = "";
    return;
  }
  try {
    const params = collectStratParams();
    const res = await window.hb.strategyAssessGrid({ params });
    const a = res.assessment || {};
    const sp = Number(a.spacingPct || 0).toFixed(3);
    const be = Number(a.breakEvenPct || 0).toFixed(3);
    const fee = a.feeBps != null ? a.feeBps : "—";
    if (a.level === "bad") {
      hint.style.color = "#ffc9c9";
      hint.textContent = `格距 ${sp}% < 费后盈亏平衡 ${be}%（费率≈${fee}bps）— 容易给交易所打工，请加宽区间或减少格数。`;
    } else if (a.level === "warn") {
      hint.style.color = "#ffe6a3";
      hint.textContent = `格距 ${sp}% 刚过盈亏平衡 ${be}%（费率≈${fee}bps）— 建议再留余量。`;
    } else {
      hint.style.color = "";
      hint.textContent = `格距 ${sp}% ≥ 安全阈值 ${Number(a.safePct || 0).toFixed(3)}%（盈亏平衡 ${be}%，费率≈${fee}bps）— 费后可跑。`;
    }
  } catch (e) {
    hint.style.color = "";
    hint.textContent = `格距校验暂不可用：${e.message || e}`;
  }
}

function renderStrategies(rows) {
  const box = $("stratList");
  if (!box) return;
  const list = rows || [];
  renderStratPnl(list);
  renderStratSummary(state.stratSummary, list);
  renderStratAlerts(state.stratAlerts);
  renderBacktestCard(state.lastBacktest);
  renderScanCard(state.lastScan);
  renderCompareCard(state.stratCompare);
  const recent = [];
  for (const s of list) {
    for (const f of s.recentFills || []) {
      recent.push({ ...f, _name: s.name });
    }
  }
  recent.sort((a, b) => String(b.ts || "").localeCompare(String(a.ts || "")));
  if (!state._stratFillsFocus) {
    renderStratFills(
      recent.slice(0, 12).map((f) => ({
        ...f,
        orderId: `${f._name || ""} ${f.orderId || ""}`.trim(),
      })),
      recent.length ? undefined : "暂无策略成交"
    );
  }
  if (!list.length) {
    box.textContent = "暂无策略实例 — 选择模板后点「创建策略」";
    box.classList.add("muted");
    return;
  }
  box.classList.remove("muted");
  box.innerHTML = list
    .map((s) => {
      const rt = s.runtime || {};
      const h = s.health || {};
      const modeTag = s.mode === "live" ? "实盘" : "模拟";
      const hTag = h.text ? ` · ${h.text}` : "";
      const meta = `${s.templateId} · ${modeTag} · ${s.status} · ticks=${rt.ticks || 0} fills=${rt.fills || 0}${hTag}${rt.lastError ? " · err" : ""}`;
      const hasPos = Number(s.pnl && s.pnl.basePos) > 0;
      return `<div class="bal-row" data-sid="${s.id}">
        <span class="asset">${escHtml(s.name)}<br/><span class="muted" style="font-weight:500;font-size:.75rem">${escHtml(meta)}</span></span>
        <span class="amt strat-actions">
          <button type="button" class="btn btn-ghost" data-act="start">启动</button>
          <button type="button" class="btn btn-ghost" data-act="pause">暂停</button>
          <button type="button" class="btn btn-ghost" data-act="resume">继续</button>
          <button type="button" class="btn btn-ghost" data-act="stop">停止</button>
          <button type="button" class="btn btn-ghost" data-act="fills">成交</button>
          <button type="button" class="btn btn-ghost" data-act="export">导出</button>
          <button type="button" class="btn btn-ghost" data-act="tick">tick</button>
          <button type="button" class="btn btn-ghost" data-act="round">整轮</button>
          <button type="button" class="btn btn-ghost" data-act="copy">复制</button>
          ${
            s.mode === "paper"
              ? `<button type="button" class="btn btn-ghost" data-act="live">→小额实盘</button>`
              : ""
          }
          ${
            s.templateId === "grid"
              ? `<button type="button" class="btn btn-ghost" data-act="regrid">重铺区间</button>`
              : ""
          }
          ${
            s.mode === "live" && s.templateId === "grid"
              ? `<button type="button" class="btn btn-ghost" data-act="reconcile">对账</button>`
              : ""
          }
          ${
            hasPos
              ? `<button type="button" class="btn btn-ghost" data-act="half">减半</button><button type="button" class="btn btn-danger" data-act="flat">平仓</button>`
              : ""
          }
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
          const midRaw = String($("gridMid").value || "").trim();
          const mid = midRaw ? Number(midRaw) : undefined;
          const flight = await window.hb.strategyPreflight({ id, mid });
          const lines = (flight.checks || [])
            .map(
              (c) =>
                `${c.level === "fail" ? "✗" : c.level === "warn" ? "!" : "✓"} ${c.msg}`
            )
            .join("\n");
          if (flight.hardFail) {
            flash(`启动前检查未通过：\n${lines}`, "error");
            $("stratResult").classList.remove("hidden");
            $("stratResult").textContent = lines;
            return;
          }
          if (target && target.mode === "live") {
            const warnNote = flight.hasWarn
              ? `\n\n存在警告，确认后仍将启动：\n${lines}`
              : `\n\n检查通过：\n${lines}`;
            if (
              !confirm(
                `确认启动实盘「${target.name}」？将按行情真实下单，可能亏损本金。${warnNote}`
              )
            ) {
              return;
            }
          } else if (flight.hasWarn) {
            if (!confirm(`启动前有警告，仍要启动「${target && target.name}」？\n${lines}`)) {
              return;
            }
          }
          const res = await window.hb.strategyStart({
            id,
            mid,
            acceptWarn: true,
          });
          state.strategies = res.strategies;
          if (res.summary) state.stratSummary = res.summary;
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
        } else if (act === "fills") {
          const res = await window.hb.strategyFills({ id, limit: 40 });
          state._stratFillsFocus = id;
          renderStratFills(res.fills, "该策略暂无成交记录");
          flash("已加载成交明细", "ok");
        } else if (act === "export") {
          const res = await window.hb.strategyExportFills({ id });
          if (res.canceled) {
            flash("已取消导出", "ok");
          } else {
            flash(`已导出 ${res.count || 0} 笔 → ${res.path}`, "ok");
          }
        } else if (act === "reconcile") {
          const res = await window.hb.strategyReconcile({ id });
          state.strategies = res.strategies;
          if (res.health) {
            state.health = res.health;
            renderHealth(res.health);
          }
          const r = res.result || {};
          flash(
            `对账完成：交易所${r.exchange || 0} 保留${r.kept || 0} 收养${r.adopted || 0} 丢弃${r.dropped || 0}`,
            "ok"
          );
        } else if (act === "half" || act === "flat") {
          const frac = act === "flat" ? 1 : 0.5;
          const label = act === "flat" ? "全部平仓" : "减仓一半";
          if (
            !confirm(
              `确认${label}？将先要求策略已停止，再市价卖出基础仓。实盘会真实下单。`
            )
          ) {
            return;
          }
          const midRaw = String($("gridMid").value || "").trim();
          const res = await window.hb.strategyFlatten({
            id,
            fraction: frac,
            mid: midRaw ? Number(midRaw) : undefined,
          });
          state.strategies = res.strategies;
          if (res.summary) state.stratSummary = res.summary;
          if (res.trades) {
            state.trades = res.trades;
            renderTrades(res.trades);
          }
          state._stratFillsFocus = id;
          if (res.strategy && res.strategy.recentFills) {
            renderStratFills(res.strategy.recentFills);
          }
          flash(`${label}完成`, "ok");
        } else if (act === "copy") {
          const res = await window.hb.strategyCopy({ id });
          state.strategies = res.strategies;
          flash(`已复制：${res.strategy.name}`, "ok");
        } else if (act === "live") {
          if (
            !confirm(
              "将按同参数创建【实盘】实例，数量默认缩至 20%。创建后不会自动启动，请自行确认再点启动。"
            )
          ) {
            return;
          }
          if (!$("stratLiveAck").checked) {
            flash("请先勾选实盘风险确认，再点「→小额实盘」", "error");
            return;
          }
          const res = await window.hb.strategyPromoteLive({
            id,
            liveAck: true,
            scale: 0.2,
          });
          state.strategies = res.strategies;
          flash(`已创建小额实盘：${res.strategy.name}（未启动）`, "ok");
        } else if (act === "regrid") {
          const midRaw = String($("gridMid").value || "").trim();
          const mid = midRaw ? Number(midRaw) : undefined;
          if (
            !confirm(
              "按当前参考中间价（或最近行情）重铺上下沿，保持原区间宽度。需先停止策略。"
            )
          ) {
            return;
          }
          const res = await window.hb.strategyRegrid({ id, mid });
          state.strategies = res.strategies;
          const p = res.strategy.params || {};
          flash(
            `已重铺：${res.strategy.name} → [${fmtNum(p.lower, 4)}, ${fmtNum(p.upper, 4)}]`,
            "ok"
          );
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

$("stratTemplate").addEventListener("change", () => {
  applyStratTemplateFields();
  refreshStratFeeHint();
});
["stratA", "stratB", "stratC"].forEach((id) => {
  const el = $(id);
  if (!el) return;
  el.addEventListener("change", refreshStratFeeHint);
  el.addEventListener("input", () => {
    clearTimeout(el._feeHintT);
    el._feeHintT = setTimeout(refreshStratFeeHint, 280);
  });
});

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
      risk: collectStratRisk(),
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
    if (res.summary) state.stratSummary = res.summary;
    state._stratFillsFocus = null;
    await refreshStratAlerts();
    renderOverview();
    flash("策略列表已刷新", "ok");
  } catch (e) {
    flash(`刷新失败：${e.message || e}`, "error");
  }
});

if ($("btnStratScan")) {
  $("btnStratScan").addEventListener("click", async () => {
    try {
      if (($("stratTemplate") && $("stratTemplate").value) !== "grid") {
        flash("参数扫描仅支持网格", "error");
        return;
      }
      const params = collectStratParams();
      flash("正在扫描参数组合…", "ok");
      const res = await window.hb.strategyScan({
        ...params,
        interval: "1h",
        limit: 168,
      });
      state.lastScan = res.scan;
      renderScanCard(res.scan);
      $("stratResult").classList.remove("hidden");
      $("stratResult").textContent = JSON.stringify(res.scan, null, 2);
      const b = res.scan && res.scan.best;
      flash(
        b
          ? `扫描完成 · 最优 g=${b.grids} w×${b.widthScale} 现金 ${fmtNum(b.cashPnl, 2)} 回撤 ${fmtNum(b.maxDrawdownPct, 1)}%`
          : "扫描完成但无有效结果",
        "ok"
      );
    } catch (e) {
      flash(`扫描失败：${e.message || e}`, "error");
    }
  });
}

if ($("btnStratReconcile")) {
  $("btnStratReconcile").addEventListener("click", async () => {
    try {
      const res = await window.hb.strategyReconcile({ all: true });
      state.strategies = res.strategies;
      if (res.health) {
        state.health = res.health;
        renderHealth(res.health);
      }
      renderOverview();
      flash(`已对账 ${(res.results && res.results.length) || 0} 个运行中限价网格`, "ok");
    } catch (e) {
      flash(`对账失败：${e.message || e}`, "error");
    }
  });
}

if ($("btnHealthRefresh")) {
  $("btnHealthRefresh").addEventListener("click", () => refreshHealth());
}
if ($("btnReconcileAll")) {
  $("btnReconcileAll").addEventListener("click", async () => {
    try {
      const res = await window.hb.strategyReconcile({ all: true });
      state.strategies = res.strategies;
      state.health = res.health;
      renderHealth(res.health);
      flash("健康页：全部对账完成", "ok");
    } catch (e) {
      flash(`对账失败：${e.message || e}`, "error");
    }
  });
}
if ($("btnOpsExport")) {
  $("btnOpsExport").addEventListener("click", async () => {
    try {
      const res = await window.hb.opsExport();
      if (res.canceled) {
        flash("已取消导出", "ok");
        return;
      }
      flash(`运维包已导出：${res.path}`, "ok");
    } catch (e) {
      flash(`导出失败：${e.message || e}`, "error");
    }
  });
}
if ($("btnFeeSave")) {
  $("btnFeeSave").addEventListener("click", async () => {
    try {
      const res = await window.hb.feeTiersSet({
        makerBps: Number($("feeMaker") && $("feeMaker").value),
        takerBps: Number($("feeTaker") && $("feeTaker").value),
        limitAs: ($("feeLimitAs") && $("feeLimitAs").value) || "maker",
      });
      flash(
        `费率已保存 · maker ${res.tiers.makerBps} / taker ${res.tiers.takerBps} · 限价按 ${res.tiers.limitAs}`,
        "ok"
      );
    } catch (e) {
      flash(`费率保存失败：${e.message || e}`, "error");
    }
  });
}

if ($("btnStratBacktest")) {
  $("btnStratBacktest").addEventListener("click", async () => {
    try {
      if (($("stratTemplate") && $("stratTemplate").value) !== "grid") {
        flash("简易回测目前仅支持网格模板", "error");
        return;
      }
      const params = collectStratParams();
      const focus =
        (state.strategies || []).find((s) => s.status === "running") ||
        (state.strategies || [])[0];
      flash("正在拉取K线并回测…", "ok");
      const res = await window.hb.strategyBacktest({
        ...params,
        interval: "1h",
        limit: 168,
        compareStrategyId: focus && focus.id,
      });
      const r = res.result || {};
      state.lastBacktest = r;
      state.stratCompare = res.compare;
      renderBacktestCard(r);
      renderCompareCard(res.compare);
      $("stratResult").classList.remove("hidden");
      $("stratResult").textContent = JSON.stringify(r, null, 2);
      flash(
        `回测完成 · 回撤 ${fmtNum(r.maxDrawdownPct, 2)}% · 现金 ${fmtNum(r.cashPnl, 2)} · ${r.verdictText || ""}`,
        r.verdict === "negative" ? "error" : "ok"
      );
    } catch (e) {
      flash(`回测失败：${e.message || e}`, "error");
    }
  });
}

if ($("btnTgSave")) {
  $("btnTgSave").addEventListener("click", async () => {
    try {
      await window.hb.telegramSet({
        enabled: Boolean($("tgEnabled") && $("tgEnabled").checked),
        botToken: $("tgToken") && $("tgToken").value,
        chatId: $("tgChat") && $("tgChat").value,
      });
      flash("Telegram 告警设置已保存", "ok");
    } catch (e) {
      flash(`保存失败：${e.message || e}`, "error");
    }
  });
}
if ($("btnTgTest")) {
  $("btnTgTest").addEventListener("click", async () => {
    try {
      await window.hb.telegramSet({
        enabled: Boolean($("tgEnabled") && $("tgEnabled").checked),
        botToken: $("tgToken") && $("tgToken").value,
        chatId: $("tgChat") && $("tgChat").value,
      });
      await window.hb.telegramTest();
      flash("测试消息已发送，请检查 Telegram", "ok");
    } catch (e) {
      flash(`测试失败：${e.message || e}`, "error");
    }
  });
}

if ($("btnStratStopAll")) {
  $("btnStratStopAll").addEventListener("click", async () => {
    const running = (state.strategies || []).filter(
      (s) => s.status === "running" || s.status === "paused"
    );
    if (!running.length) {
      flash("当前没有运行中的策略", "ok");
      return;
    }
    if (
      !confirm(
        `确认一键停止全部策略？将停止 ${running.length} 个运行/暂停中的实例。`
      )
    ) {
      return;
    }
    try {
      const res = await window.hb.strategyStopAll();
      state.strategies = res.strategies;
      renderOverview();
      flash(`已停止 ${res.stopped || 0} 个策略`, "ok");
    } catch (e) {
      flash(`一键停止失败：${e.message || e}`, "error");
    }
  });
}

// light polling while any strategy running
setInterval(async () => {
  try {
    if (!state || !state.strategies) return;
    if (!state.strategies.some((s) => s.status === "running")) return;
    const res = await window.hb.strategyList();
    state.strategies = res.strategies;
    if (res.paper) state.paper = res.paper;
    if (res.summary) state.stratSummary = res.summary;
    await refreshStratAlerts();
    if (state.venue && state.venue.venue_kind === "dex") {
      renderOverview();
    } else {
      renderStrategies(state.strategies);
    }
    const tr = await window.hb.listTrades();
    state.trades = tr.trades;
    renderTrades(tr.trades || []);
  } catch {
    /* ignore */
  }
}, 6000);

reload().catch((e) => flash(`启动失败：${e.message || e}`, "error"));
