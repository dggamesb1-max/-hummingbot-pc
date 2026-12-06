"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hb", {
  bootstrap: () => ipcRenderer.invoke("hb:bootstrap"),
  acceptTerms: () => ipcRenderer.invoke("hb:acceptTerms"),
  setVenue: (payload) => ipcRenderer.invoke("hb:setVenue", payload),
  bind: (payload) => ipcRenderer.invoke("hb:bind", payload),
  unbind: (payload) => ipcRenderer.invoke("hb:unbind", payload),
  balances: () => ipcRenderer.invoke("hb:balances"),
  ticker: (payload) => ipcRenderer.invoke("hb:ticker", payload),
  trialOrder: (payload) => ipcRenderer.invoke("hb:trialOrder", payload),
  createWallet: (payload) => ipcRenderer.invoke("hb:createWallet", payload || {}),
  addWallet: (payload) => ipcRenderer.invoke("hb:addWallet", payload || {}),
  setMainWallet: (payload) =>
    ipcRenderer.invoke("hb:setMainWallet", payload || {}),
  retireWallet: (payload) =>
    ipcRenderer.invoke("hb:retireWallet", payload || {}),
  exportWalletKey: (payload) =>
    ipcRenderer.invoke("hb:exportWalletKey", payload || {}),
  bindGateway: () => ipcRenderer.invoke("hb:bindGateway"),
  gatewayEnsure: () => ipcRenderer.invoke("hb:gatewayEnsure"),
  pushBak: (note) => ipcRenderer.invoke("hb:pushBak", note),
  listTrades: () => ipcRenderer.invoke("hb:listTrades"),
  whitelistAdd: (payload) => ipcRenderer.invoke("hb:whitelistAdd", payload),
  whitelistDelete: (id) => ipcRenderer.invoke("hb:whitelistDelete", id),
  openExternal: (url) => ipcRenderer.invoke("hb:openExternal", url),
  paperGet: () => ipcRenderer.invoke("hb:paperGet"),
  paperSet: (payload) => ipcRenderer.invoke("hb:paperSet", payload),
  setCustodyCooldown: (payload) =>
    ipcRenderer.invoke("hb:setCustodyCooldown", payload || {}),
  dexQuote: (payload) => ipcRenderer.invoke("hb:dexQuote", payload),
  paperSimSwap: (payload) => ipcRenderer.invoke("hb:paperSimSwap", payload),
  gridSave: (payload) => ipcRenderer.invoke("hb:gridSave", payload),
  gridSimRun: (payload) => ipcRenderer.invoke("hb:gridSimRun", payload),
  strategyTemplates: () => ipcRenderer.invoke("hb:strategyTemplates"),
  strategyList: () => ipcRenderer.invoke("hb:strategyList"),
  strategyCreate: (payload) => ipcRenderer.invoke("hb:strategyCreate", payload),
  strategyUpdate: (payload) => ipcRenderer.invoke("hb:strategyUpdate", payload),
  strategyRemove: (id) => ipcRenderer.invoke("hb:strategyRemove", id),
  strategyStart: (payload) => ipcRenderer.invoke("hb:strategyStart", payload),
  strategyStop: (id) => ipcRenderer.invoke("hb:strategyStop", id),
  strategyStopAll: () => ipcRenderer.invoke("hb:strategyStopAll"),
  strategyAssessGrid: (payload) =>
    ipcRenderer.invoke("hb:strategyAssessGrid", payload),
  strategyPromoteLive: (payload) =>
    ipcRenderer.invoke("hb:strategyPromoteLive", payload),
  strategyRegrid: (payload) => ipcRenderer.invoke("hb:strategyRegrid", payload),
  strategyPreflight: (payload) =>
    ipcRenderer.invoke("hb:strategyPreflight", payload),
  strategyFills: (payload) => ipcRenderer.invoke("hb:strategyFills", payload),
  strategyFlatten: (payload) =>
    ipcRenderer.invoke("hb:strategyFlatten", payload),
  strategySummary: () => ipcRenderer.invoke("hb:strategySummary"),
  strategyBacktest: (payload) =>
    ipcRenderer.invoke("hb:strategyBacktest", payload),
  strategyCompare: (payload) =>
    ipcRenderer.invoke("hb:strategyCompare", payload),
  telegramGet: () => ipcRenderer.invoke("hb:telegramGet"),
  telegramSet: (payload) => ipcRenderer.invoke("hb:telegramSet", payload),
  telegramTest: () => ipcRenderer.invoke("hb:telegramTest"),
  strategyReconcile: (payload) =>
    ipcRenderer.invoke("hb:strategyReconcile", payload),
  strategyScan: (payload) => ipcRenderer.invoke("hb:strategyScan", payload),
  strategyHealth: () => ipcRenderer.invoke("hb:strategyHealth"),
  feeTiersGet: () => ipcRenderer.invoke("hb:feeTiersGet"),
  feeTiersSet: (payload) => ipcRenderer.invoke("hb:feeTiersSet", payload),
  strategyDurability: (payload) =>
    ipcRenderer.invoke("hb:strategyDurability", payload),
  opsExport: () => ipcRenderer.invoke("hb:opsExport"),
  strategyExportFills: (payload) =>
    ipcRenderer.invoke("hb:strategyExportFills", payload),
  strategyAlerts: (payload) => ipcRenderer.invoke("hb:strategyAlerts", payload),
  strategyPause: (id) => ipcRenderer.invoke("hb:strategyPause", id),
  strategyResume: (id) => ipcRenderer.invoke("hb:strategyResume", id),
  strategyCopy: (payload) => ipcRenderer.invoke("hb:strategyCopy", payload),
  strategyTick: (payload) => ipcRenderer.invoke("hb:strategyTick", payload),
  dexSwap: (payload) => ipcRenderer.invoke("hb:dexSwap", payload),
  withdraw: (payload) => ipcRenderer.invoke("hb:withdraw", payload),
});
