"use strict";

/** @typedef {'grid'|'dca'} TemplateId */

/**
 * Strategy templates available in PC client.
 * Live execution comes later; paper/sim is the default path.
 */
const TEMPLATES = {
  grid: {
    id: "grid",
    name: "区间网格",
    blurb: "上下沿内挂买卖网格；默认限价挂撤（CEX），也可市价 tick；破位自动停。",
    modes: ["paper", "live"],
    defaultParams: {
      base: "",
      quote: "",
      lower: 2800,
      upper: 3600,
      grids: 5,
      amountPerGrid: 0.01,
      slippagePct: 1,
      orderType: "limit",
    },
    defaultRisk: {
      // 默认开启小资金闸门；0 = 不拦截（可在表单改）
      maxNotionalPerOrder: 50,
      maxOrdersPerDay: 80,
      maxBaseHold: 0.5,
      maxDailyLossStable: 200,
    },
  },
  dca: {
    id: "dca",
    name: "定投买入",
    blurb: "按时间间隔用稳定币定额买入 Base；模拟可快测，实盘建议间隔≥60秒。",
    modes: ["paper", "live"],
    defaultParams: {
      base: "",
      quote: "",
      amountStable: 100,
      intervalSec: 10,
      maxRounds: 20,
      slippagePct: 1,
    },
    defaultRisk: {
      maxNotionalPerOrder: 50,
      maxOrdersPerDay: 40,
      maxBaseHold: 0.5,
      maxDailyLossStable: 200,
    },
  },
};

function listTemplates() {
  return Object.values(TEMPLATES);
}

function getTemplate(id) {
  return TEMPLATES[String(id)] || null;
}

module.exports = {
  TEMPLATES,
  listTemplates,
  getTemplate,
};
