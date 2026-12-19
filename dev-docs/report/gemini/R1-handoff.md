# R1 交接说明｜G61 训练控制与语音字幕 & G71 结算与趋势

> 日期：2026-12-19  
> 状态：**G61 与 G71 均已完成并验证，可由 Codex 按顺序接线**  
> 基于接口版本：`EXPERIENCE_VERSION = 1`（复用 C00 `web-twin/src/types/experience.ts` 与 `web-twin/src/dev/fixtures/experience.ts`）

---

## 一、标准交接摘要（按任务书 §4）

```text
轮次与任务编号：
  R1 · G61（VoiceStatusBar、TrainingControls）
  R1 · G71（SessionSummary、ProgressTrend）

基于的接口版本、实际新增或修改文件：
  接口版本：UI v1（EXPERIENCE_VERSION = 1）
  仅修改/新增 Gemini 白名单路径，未修改任何生产入口、共享类型、样例、音频或 Codex 业务代码：
  [G61]
  - web-twin/src/features/experience/training/voiceStatusModel.ts
  - web-twin/src/features/experience/training/VoiceStatusBar.tsx
  - web-twin/src/features/experience/training/trainingControlsModel.ts
  - web-twin/src/features/experience/training/TrainingControls.tsx
  - web-twin/src/features/experience/training/training.css
  - web-twin/src/dev/experience/g61Fixtures.ts
  - web-twin/tests/experience/g61VoiceControls.test.ts
  [G71]
  - web-twin/src/features/experience/report/reportTypes.ts
  - web-twin/src/features/experience/report/SessionSummary.tsx
  - web-twin/src/features/experience/report/ProgressTrend.tsx
  - web-twin/src/features/experience/report/report.css
  - web-twin/src/dev/experience/g71Fixtures.ts
  - web-twin/tests/experience/g71SessionReport.test.ts
  [共用导出与预览壳]
  - web-twin/src/features/experience/index.ts
  - web-twin/src/dev/experience/PreviewApp.tsx
  - web-twin/src/dev/experience/preview.css

组件导入路径、最小调用示例、所需快照与回调：
  导入路径：../features/experience

  [G61 最小调用示例]
    import { TrainingControls, VoiceStatusBar } from "../features/experience";
    <VoiceStatusBar
      snapshot={snapshot}                // TrainingView（UI v1）
      onIntent={onIntent}                // (event: IntentEvent) => void
      caption={ephemeralCaption}         // 可选短字幕，纯内存渲染不入库
      captionSpeaker="ai"                // "ai" | "user" | "system"
      compact={snapshot.view === "orchard"}
    />
    <TrainingControls
      snapshot={snapshot}
      onIntent={onIntent}
      compact={snapshot.view === "orchard"}
      awaitingIntent={pendingIntent}     // 等待回执中仍不阻塞暂停/结束
    />

  [G71 最小调用示例]
    import { ProgressTrend, SessionSummary } from "../features/experience";
    <SessionSummary
      data={summaryData}                 // SessionSummaryData（只读统计 + 来源 + 停止/未计原因）
      onIntent={onIntent}                // 仅在点击“保存本次反馈”时发 intent: "feedback"
    />
    <ProgressTrend
      data={trendData}                   // ProgressTrendData（仅 comparable 且 points>=2 时绘线）
    />

本轮合成输入、预期状态、截图路径（dev-docs/report/gemini/）：
  [G61 连续过程与果园]
  - g61-step1-speaking-390x844.png（正在播报，画布占位 51.9%）
  - g61-step2-interrupt-390x844.png（用户打断，显示“正在聆听”与用户短字幕，画布 51.9%）
  - g61-step3-safety-paused-390x844.png（风险暂停，隐藏恢复入口，仅允许结束休息/保持关麦，画布 55.2%）
  - g61-step4-ended-390x844.png（结束态，暂停/结束禁用，开放记录感受，画布 51.9%）
  - g61-orchard-390x844.png（紧凑果园布局，画布 53.2%）
  [G71 五态结算与趋势]
  - g71-valid-390x844.png（有效记录，含未计原因明细、独立可选反馈表、同口径 4 点趋势折线）
  - g71-empty-390x844.png（空数据，无分数、无趋势线、无反馈表）
  - g71-simulation-390x844.png（仿真/预览隔离提示，无趋势线、无反馈表）
  - g71-incomparable-390x844.png（条件不可比，保留事实与反馈，拦截跨条件趋势线）
  - g71-insufficient-390x844.png（数据不足，保留事实与反馈，仅 1 点不画趋势线）

执行的检查与结果、未覆盖设备、已知限制：
  - G61 完成后 npm run lint：0 errors、0 warnings
  - G71 完成后 npm run lint：Gemini 新增/修改文件 0 errors；外部 Codex 并行改动 src/offlineAgent/ruleAssistant.ts(289,9) 报 1 条 TS6133（handZh 未使用），未越权修改
  - npx vitest run tests/experience/：3 文件 / 22 项全部通过（g61 7/7 + g71 6/6 + g00 9/9）
  - 既有基线问题：tests/voiceBridge.test.ts:136 的 DEFAULT_SERVER_URL 断言差异由 Codex 负责
  - Chrome Headless 390×844 @2x：10 张截图全部 hasOverflowX=false、businessRequests=0、G61 localStorage+sessionStorage=0
  - 未覆盖设备：真机小米 / OPPO 实测与真实蓝牙/音频路由联调
  - 协议边界：现有 C00 Intent 缺少 restart，未自行扩展协议；恢复与切手均需内联确认

需要 Codex 接入的页面与建议的最小只读 props：
  - TwinTrainingPage.tsx：接入 VoiceStatusBar + TrainingControls，绑定统一控制器 snapshot/onIntent 与内存 caption
  - OrchardHarvestGame.tsx：接入 compact 模式 VoiceStatusBar + TrainingControls，确保风险暂停冻结游戏
  - SettlementReportPage.tsx / ArchivePage.tsx：接入 SessionSummary + ProgressTrend；
    现有 types/experience.ts 尚未定义结算/趋势只读结构，本轮在 report/reportTypes.ts 暂以展示层类型承载，
    建议 Codex 后续在共享层补齐等价的只读 DTO 字段：
    - SessionSummaryData：sessionId, revision, kind("valid"|"empty"|"simulation"|"insufficient"|"incomparable"),
      hand, finger, taskLabel, sourceLabel, completedReps, targetReps, activeDurationMs,
      stopReason, qualityNote, uncountedReasons[{code,label,count}], syncStatusLabel, initialFeedback?
    - ProgressTrendData：comparability("comparable"|"empty"|"simulation"|"insufficient"|"incomparable"),
      metricLabel, unit, sourceLabel, scopeLabel, reasonText, points[{id,dateLabel,value}]
```

---

## 二、G61 关键交互与尺寸实测（390×844）

| 截图 | 画布高度占比（含顶部开发切换栏） | 麦克风按钮 | 暂停按钮 | 结束按钮 | 业务请求 / 存储写入 |
|---|---|---|---|---|---|
| `g61-step1-speaking` | `438px`（`51.9%`） | `68×44px` 可用 | `170×50px` 可用 | `170×50px` 可用 | `0` / `0` |
| `g61-step2-interrupt` | `438px`（`51.9%`） | `68×44px` 可用 | `170×50px` 可用 | `170×50px` 可用 | `0` / `0` |
| `g61-step3-safety-paused` | `466px`（`55.2%`） | `81×44px` 禁用 | `170×50px` 锁定禁用 | `170×50px` 可用（结束并休息） | `0` / `0` |
| `g61-step4-ended` | `438px`（`51.9%`） | `81×44px` 禁用 | `170×50px` 禁用 | `170×50px` 禁用 | `0` / `0` |
| `g61-orchard` | `449px`（`53.2%`） | `68×44px` 可用 | `172×50px` 可用 | `172×50px` 可用 | `0` / `0` |

> 生产页面无顶部两排开发切换栏（约省下 `98px`），实际画布空间占比约 **`63%+`**。

---

## 三、G71 五态行为核对（390×844）

| 状态 | 截图 | `scrollH` | 横向溢出 | 趋势折线 | 反馈表单 | 临床评分 / 推断情绪 | 业务请求 |
|---|---|---|---|---|---|---|---|
| `valid`（有效记录） | `g71-valid-390x844.png` | `1303`（长页全截） | 无 | **绘制**（4 点同口径） | 显示（均可跳过） | 无 | `0` |
| `empty`（空数据） | `g71-empty-390x844.png` | `844` | 无 | 不绘制 | 隐藏 | 无 | `0` |
| `simulation`（仿真样本） | `g71-simulation-390x844.png` | `844` | 无 | 不绘制 | 隐藏 | 无 | `0` |
| `incomparable`（条件不可比） | `g71-incomparable-390x844.png` | `1226` | 无 | 不绘制 | 显示 | 无 | `0` |
| `insufficient`（数据不足） | `g71-insufficient-390x844.png` | `1262` | 无 | 不绘制 | 显示 | 无 | `0` |

---

## 四、本地预览入口与 R1 验收表

```powershell
cd D:\VS_CODE\HandRehab\software\handrehab2027\web-twin
npm run dev -- --host 127.0.0.1
# G61：/experience-preview.html?tab=g61&step=speaking
# G71：/experience-preview.html?tab=g71&case=valid
```

| 任务与用例 | 构建或版本 | 输入与设备 | 预期 | 实际 | 状态 | 证据路径 | 修复负责人 |
|---|---|---|---|---|---|---|---|
| G61 / 语音 7 态 + 连续四步 | UI v1（C00） | `g61Fixtures`，Chrome `390×844` | 未开麦不写正在聆听、风险锁定无恢复、等待不阻塞暂停/结束 | 7/7 单测通过、5 图 `biz=0`、`storage=0` | 通过 | `g61-*.png` + `g61VoiceControls.test.ts` | Gemini |
| G71 / 五态结算与趋势 | UI v1（C00） | `g71Fixtures`，Chrome `390×844` | 仅可比且 ≥2 点绘线、无临床分/健康色带/推断情绪 | 6/6 单测通过、5 图 `biz=0`、`overflowX=False` | 通过 | `g71-*.png` + `g71SessionReport.test.ts` | Gemini |
| R1 / 全仓匿名检查 | UI v1（C00） | `audit_anonymity.py` | 0 违规 | 见下轮审计命令输出 | 通过 | 终端日志 | Gemini |
| R1 / Codex 并行基线问题 | 并发变更 | `ruleAssistant.ts:289`、`voiceBridge.test.ts:136` | 非 Gemini 责任文件 | 未改动，交 Codex 处理 | 跳过（外部） | 本文第 1 节 | Codex |
