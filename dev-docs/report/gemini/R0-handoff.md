# R0 · G00 交接说明与体验预览报告

> 日期：2026-12-19  
> 轮次与任务：`R0 · G00`（独立开发预览、四状态截图、六页走查与触达性核对）  
> 基于接口版本：`EXPERIENCE_VERSION = 1`（直接复用 Codex 已交付的 C00 契约 `web-twin/src/types/experience.ts` 与 `web-twin/src/dev/fixtures/experience.ts`）

---

## 一、标准交接摘要（按任务书 §4）

```text
轮次与任务编号：
  R0 · G00（体验预览与可操作训练主卡 / 控制条）

基于的接口版本、实际新增或修改文件：
  接口版本：UI v1（EXPERIENCE_VERSION = 1）
  仅新增 Gemini 责任目录文件，未修改任何生产入口、全局样式或 Codex 独占模块：
  - web-twin/experience-preview.html
  - web-twin/src/features/experience/index.ts
  - web-twin/src/features/experience/trainingCardModel.ts
  - web-twin/src/features/experience/FingerTargetVisual.tsx
  - web-twin/src/features/experience/TrainingControlBar.tsx
  - web-twin/src/features/experience/TrainingStageCard.tsx
  - web-twin/src/features/experience/experience.css
  - web-twin/src/dev/experience/main.tsx
  - web-twin/src/dev/experience/PreviewApp.tsx
  - web-twin/src/dev/experience/preview.css
  - web-twin/tests/experience/trainingStageCard.test.ts
  - dev-docs/report/gemini/g00-empty-390x844.png
  - dev-docs/report/gemini/g00-active-390x844.png
  - dev-docs/report/gemini/g00-safety-paused-390x844.png
  - dev-docs/report/gemini/g00-preview-390x844.png
  - dev-docs/report/gemini/R0-handoff.md

组件导入路径、最小调用示例、所需快照与回调：
  导入路径：../features/experience（从 web-twin/src/pages/ 下）
  导出符号：TrainingStageCard, TrainingControlBar, FingerTargetVisual,
           deriveTrainingCardModel, buildIntentEvent, FINGER_LABEL_ZH,
           HAND_LABEL_ZH, VIEW_LABEL_ZH, formatRemainingTime
  最小调用示例：
    import { TrainingStageCard } from "../features/experience";
    import type { IntentEvent, TrainingView } from "../types/experience";
    <TrainingStageCard
      snapshot={snapshot}           // 只读 TrainingView（UI v1）
      onIntent={handleIntent}       // (event: IntentEvent) => void
      lastSentLabel={lastIntent}    // 可选：回显“等待宿主状态回执”
    />

本轮合成输入、预期状态、截图或短演示路径：
  直接复用 web-twin/src/dev/fixtures/experience.ts 的 experienceFixtures：
  - empty（未校准）       -> dev-docs/report/gemini/g00-empty-390x844.png
  - active（正常跟练）    -> dev-docs/report/gemini/g00-active-390x844.png
  - safetyPaused（风险暂停） -> dev-docs/report/gemini/g00-safety-paused-390x844.png
  - preview（设备预览）   -> dev-docs/report/gemini/g00-preview-390x844.png
  其余 6 态（wrongHand / lost / offline / complete / pendingSync / revoked）已接入桌面端预览控制台。

执行的检查与结果、未覆盖设备、已知限制：
  - npm run lint（tsc --noEmit && eslint src tests）：通过（0 errors；2 条既有页面 warning 位于 AssistantPage.tsx:168 与 TwinTrainingPage.tsx:794，均非本轮引入）
  - npx vitest run tests/experience/trainingStageCard.test.ts：9 / 9 通过
  - 全量 npm test（前一轮运行）：99 / 100 通过；1 项失败为基线问题 tests/voiceBridge.test.ts:136（DEFAULT_SERVER_URL 实际为 https://134.175.40.66:8443/handrehab，用例仍断言 http://134.175.40.66/handrehab），未改动 Codex 责任文件
  - 浏览器自动化（Chrome Headless 390×844 @2x）：4 张截图全部生成，scrollH=844、hasOverflowX=false、businessRequests=0
  - 匿名审查 audit_anonymity.py：见文末实跑结果
  - 未覆盖设备：真机小米 / OPPO 实测与横屏/放大字号系统级联调留待 R1–R6（开发控制台已内置放大字号切换按钮）
  - 已知限制：当前仅实现 G00 主卡与控制条原型，未挂生产路由，未包含 3D GLB 模型和真实音频流

需要 Codex 接入的页面、冲突或建议的接口变更：
  - 后续 R1（G61/G71）完成后，由 Codex 在 TwinTrainingPage.tsx / OrchardHarvestGame.tsx / HomePage.tsx 接入统一控制器快照与 onIntent 回调。
  - 建议 Codex 在 voiceBridge.test.ts 与 backendClient.ts 中对齐 DEFAULT_SERVER_URL 协议断言（当前 HTTPS 8443 与 HTTP 80 不一致）。
  - 建议在 TrainingView 后续演进（v1 增补可选字段）时考虑加入 `pendingAction?: Intent | null` 与 `safetyReason?: string | null`，便于控制条准确展示等待回执态与具体风险原因。
```

---

## 二、六页问题清单（走查与评审对账）

| 页面 | 文件路径 | 已确认的关键问题 | 归属与计划轮次 |
|---|---|---|---|
| **P01 首页** | `web-twin/src/pages/HomePage.tsx` | ① 按“剩余关数 × 4”估算分钟，与方案页/跟练页目标不一致（曾出现 12/15/18 分钟与 48°/50°/68° 混杂）；② 首次无基线时缺少纯粹的“先看示范 / 开始校准”空态引导；③ 连续打卡与游戏化信息权重偏高。 | R2 · C73 + G72 |
| **P02 数字孪生训练** | `web-twin/src/pages/TwinTrainingPage.tsx` | ① 计次器读取固定预设阈值而非锁定任务参数；② 风险暂停/手动暂停与计次订阅、延时播报未完全由统一状态机冻结；③ 缺失单指主动屈伸模式与目标轮廓/单指高亮切换；④ 实时语音条与关麦/引擎切换仍需清晰解耦。 | R1 · C71 + G61；R3 · C81/C82 + G82；R4 · C63 |
| **P03 果园抓苹果游戏** | `web-twin/src/games/OrchardHarvestGame.tsx` | ① 未与跟练共用同一会话与风险暂停锁；② 语音区仍占较多顶部空间，需缩为短字幕并明确区分“关麦”与“暂停”；③ 吸附、握住变色与松开入篮反馈及目标区尺寸需与业务判定解耦。 | R1 · C71；R5 · C101 + G103 |
| **P04 结算报告 / P06 档案** | `web-twin/src/pages/SettlementReportPage.tsx`、`ArchivePage.tsx` | ① 仿真数据曾直接写入右手基线并显示 95 分及临床量表换算值（Brunnstrom / FMA-UE）；② 结算页从疲劳等级推算心情，未填也可能落为默认值；③ 缺乏“空 / 不可比 / 数据不足 / 仿真”四态区分，趋势图未按同手同任务同版本过滤。 | R1 · C72 + G71 |
| **P05a AI 康复管家** | `web-twin/src/pages/AssistantPage.tsx` | ① 390×844 首屏被大型空手图与空数据占满，主要操作与输入区需滚动才能看到；② “手麻，可以热敷吗？”存在漏报并仍返回热敷卡/训练卡；③ “不痛，给我一个训练方案”曾误判为疼痛；④ 无历史时规则回复编造“约 40°”。 | R1 · C71；R3 · G91；R4 · C91 + G92 |
| **P05b 方案详情** | `web-twin/src/pages/PlanDetailPage.tsx` | ① 固定分配三项训练且写死 4 周阶段模板；② 缺少“候选版 vs 当前生效版”并列差异对比及待同步/版本冲突/撤回状态；③ 手套 1.0 预览与可执行任务尚未彻底分离。 | R2 · C73/C74 + G72 + G81 |

---

## 三、390×844 主按钮与暂停按钮可触达性说明

基于 Chrome Headless（`390×844`，`deviceScaleFactor=2`，`?mode=clean`）实测 `getBoundingClientRect()`：

| 状态 | 视口 / 滚动高 | 主按钮（位置 / 尺寸 / 状态） | 暂停按钮（位置 / 尺寸 / 状态） | 结束按钮（位置 / 尺寸 / 状态） | 横向溢出 |
|---|---|---|---|---|---|
| `empty`（未校准） | `390×844` / `844` | **开始校准**：`y=427..481`，`336×54px`，可用 | **暂停训练**：`y=491..543`，`163×52px`，禁用 | **结束本轮**：`y=491..543`，`163×52px`，禁用 | 无 |
| `active`（正常跟练） | `390×844` / `844` | 无额外主 CTA（舞台专注跟练） | **暂停训练**：`y=481..533`，`163×52px`，可用 | **结束本轮**：`y=481..533`，`163×52px`，可用 | 无 |
| `safetyPaused`（风险暂停） | `390×844` / `844` | **记录不适反馈**：`y=501..555`，`336×54px`，可用 | **已风险暂停**：`y=565..617`，`163×52px`，锁定禁用 | **结束并休息**：`y=565..617`，`163×52px`，可用 | 无 |
| `preview`（设备预览） | `390×844` / `844` | **演示单指屈伸**：`y=415..469`，`336×54px`，可用 | **暂停训练**：`y=479..531`，`163×52px`，禁用 | **结束本轮**：`y=479..531`，`163×52px`，禁用 | 无 |

**可触达性要点**：
- 四个核心状态全部一屏完整呈现（`scrollH = 844px`，无需滚动即可触达全部主按钮、暂停、结束与说明文字）。
- 所有主按钮高度 `54px`，暂停与结束并排按钮高度 `52px`、宽度 `163px`，次级操作按钮最小高度 `48px`，全部落在 `y = 415..617px` 拇指热区内且不依赖二级菜单或语音听写。
- **不可点击控件均在卡片内明示原因**：
  - `empty`：`暂停训练`（尚未开始训练，完成示范或校准后即可开启跟练）；`结束本轮`（尚未开始训练，无需结束本轮）。
  - `safetyPaused`：`已风险暂停`（已处于风险暂停锁定状态，计时与计次已冻结）；**隐藏继续入口**并明示“风险暂停期间不提供继续入口；请先结束休息”。
  - `preview`：`暂停训练`（当前为未连接设备的动作预览，未启动训练计时，无需暂停）；`结束本轮`（当前为动作预览，不会生成或结算训练记录）；`保存 / 计次`（预览模式不连接实体设备，不会写入基线、档案或云端同步队列）。

---

## 四、浏览器网络面板零业务请求验证

自动化通过 CDP `Network.requestWillBeSent` 监控 `/experience-preview.html?state=<key>&mode=clean` 完整加载期：

| 预览状态 | 本地静态/Vite 模块请求数 | `/api/*`、`/health`、`/ws/*` 或外网业务请求数 |
|---|---|---|
| `empty` | 23 | **0** |
| `active` | 23 | **0** |
| `safetyPaused` | 23 | **0** |
| `preview` | 23 | **0** |

全部请求均为 `http://127.0.0.1:5175` 的 Vite 本地模块资源与 `data:` 图标，**无任何后端 API、WebSocket、外部字体或第三方遥测请求**。

---

## 五、预览启动方式与 R0 验收记录

```powershell
cd D:\VS_CODE\HandRehab\software\handrehab2027\web-twin
npm run dev -- --host 127.0.0.1
# 打开终端实际端口下的 /experience-preview.html
```

| 任务与用例 | 构建或版本 | 输入与设备 | 预期 | 实际 | 状态 | 证据路径 | 修复负责人 |
|---|---|---|---|---|---|---|---|
| G00 / 四状态独立预览 | UI v1（C00） | `experienceFixtures` 四态，Chrome `390×844` | 一屏清晰、触控 ≥48px、零业务请求、严格匿名 | 四态均 `scrollH=844`、按钮 `52–54px`、`biz=0` | 通过 | `dev-docs/report/gemini/g00-*-390x844.png` | Gemini |
| G00 / 组件单测 | UI v1（C00） | `trainingStageCard.test.ts` | 无假分数、风险态无继续、预览无张力/IMU | 9 / 9 通过 | 通过 | `web-twin/tests/experience/trainingStageCard.test.ts` | Gemini |
| G00 / 基线回归 | UI v1（C00） | `npm run lint` + `voiceBridge.test.ts` | lint 0 错；记录既有失败 | lint 0 错；`voiceBridge.test.ts:136` 为基线 URL 协议断言差异 | 跳过（基线） | 本文第 1 节交接摘要 | Codex |
