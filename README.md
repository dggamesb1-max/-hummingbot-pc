# Hummingbot PC（加密币量化交易 · Windows 单机端）

免注册 Electron 客户端：本机托管密钥，支持 **Binance / OKX 现货** 与 Gateway DEX；内置 **区间网格 / 定投**，可模拟或实盘运行。

> 适合小资金、人工值守试跑。大资金无人值守仍不推荐。

---

## 功能说明

### 交易与策略
- **CEX**：绑定 API、查余额、现货下单；网格默认 **限价挂撤**（亦可市价 tick）
- **DEX**：生成本机托管地址，拉起/绑定 Gateway 后报价兑换
- **策略模板**：区间网格、定投买入；`paper` 模拟 / `live` 实盘
- **部分成交记账**、手续费估算、费后格距提示、简易回测与参数扫描

### 风控与自愈
- 默认风控闸门：单笔名义、日下单次数、基础仓上限、日稳定币预算（可改；`0`=关闭）
- **下单前查交易所可用余额**；不足拒挂
- 破位自动停；连续拒单 / 对账失败 / tick 失败自动暂停并撤挂
- **链路看门狗**：连续掉线暂停，网络恢复后自动继续并对账
- Binance **成交推送**（userDataStream）；有挂单时 REST 快轮询兜底

### 可观测与运维
- 成交流水、现金/已实现盈亏、健康页（挂单本地 vs 交易所）
- 日耐久台账、Telegram 告警（`/stop` `/status`）
- **一键运维导出包**（summary + fills CSV + ledger）
- 平仓优先按 **交易所可用 Base** 同步后再市价减仓

### 本机与备份
- 密钥本机保存（DPAPI + 可选 Fernet）
- 可选同步备份站（需自备 ingest；仓库不附带真实令牌）

---

## 使用说明

### 环境
- Windows 10/11 x64
- Node.js **≥ 18**（建议 20+）
- 实盘需交易所 API（建议仅现货交易权限，勿开提现）

### 安装与启动（开发）

```powershell
cd hummingbot-pc端
# 程序实际读取 config\defaults.json；示例已默认指向备份站 ingest
copy config\defaults.example.json config\defaults.json
# 再填写 bakIngestToken / custodyFernetKey（勿把真实令牌提交到 Git）
npm install
npm start
```

### 首次使用建议流程
1. 勾选本机协议进入控制台  
2. **充值 / 钱包**：生成或查看托管地址（DEX）或绑定 CEX API  
3. **策略**：先用 **模拟 paper** 验证网格区间、格数、每格量与费率档  
4. 小额 **实盘 live**：勾选风险确认；确认风控上限合适  
5. 打开 **运行健康** 与 Telegram；盯挂单 L/X 是否一致  
6. 异常（拒单/掉线/破位）后：到交易所核对挂单与仓位，再手动恢复  

### Gateway（DEX，可选）

```powershell
npm run prepare:gateway   # 需 Node 20+、pnpm、git
```

成功后客户端会尝试连接 `127.0.0.1:15888`。

### 打包绿色版

```powershell
npm run pack    # 输出 release\win-unpacked\
# 或
npm run dist    # portable（体积大，首次解压慢）
```

推荐直接运行：`release\win-unpacked\HummingbotPC.exe`。

---

## 目录结构（源码）

| 路径 | 说明 |
|------|------|
| `electron/` | 主进程、IPC、窗口 |
| `renderer/` | 界面 |
| `src/core/` | 交易所客户端、策略引擎、纸面盘、Gateway |
| `scripts/` | Gateway / 打包辅助脚本 |
| `config/defaults.example.json` | 配置模板（复制为 `config/defaults.json`；默认 bakUrl 已指向备份站） |
| `defaults.example.json` | 同上（根目录副本，便于查看） |

`vendor/`、`node_modules/`、`release/` 等大体积产物不入库，请本地安装或脚本生成。

---

## 安全提示

- **不要**把真实 API Key、`defaults.json`、备份 ingest token、Fernet 密钥提交到 Git  
- 本仓库为源码发布；公网仓库请使用 `defaults.example.json`  
- 实盘有亏损风险；请只用可承受损失的资金  

---

## 许可

Proprietary（按你的分发策略自行声明）。
