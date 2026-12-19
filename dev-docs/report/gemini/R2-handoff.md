# R2 交接说明｜G81+C82 四指单指预览与 G72 首页/方案/AI 助手生产接线

> 日期：2026-12-19  
> 状态：**G81+C82 与 G72 组件及生产接线、Android Debug APK 构建均已完成，正在进行真机非语音项实测（语音实测待安静环境后补充）**  
> 承接文档：`dev-docs/report/Codex-to-Gemini-handoff.md`、`dev-docs/plans/R2-gemini-start.md`  
> 说明：保留全部既有 Codex 与 LongCat 未提交改动，未执行 `git reset` / 清理，未连接 BLE，未做远端部署。

---

## 一、标准交接摘要

```text
轮次与任务编号：
  R2 · G81 + C82（四指手套单指屈伸预览组件 + /glove-preview 生产路由替换旧 mock_glove）
  R2 · G72（TodayPlan、PlanReview 组件 + planTasks 动态任务真源 + 首页/方案/AI 助手生产同步）

基于的接口版本与代码边界：
  基于 UI v1（EXPERIENCE_VERSION = 1）与现有 RehabPrescription / LocalSessionRecord 协议。
  新增/修改文件范围：
  [G81 + C82 动作预览与生产路由]
  - web-twin/src/twin/presentation/singleFingerMotion.ts（新增）
  - web-twin/src/twin/presentation/SingleFingerPreviewCanvas.tsx（新增）
  - web-twin/src/features/experience/preview/GlovePreview.tsx（新增）
  - web-twin/src/features/experience/preview/glovePreview.css（新增）
  - web-twin/src/app/routes.ts（修改：新增 "/glove-preview" 到 RoutePath 与 KNOWN_PATHS）
  - web-twin/src/App.tsx（修改：移除旧 previewMock()/mock_glove 进 /twin 入口，替换为 openGlovePreview() -> /glove-preview?hand=...）

  [G72 首页/方案/动态任务与 AI 助手同步]
  - web-twin/src/training/planTasks.ts（新增：buildTodayPlanState、computePlanDiffRows）
  - web-twin/src/features/experience/home/homePlanTypes.ts（新增）
  - web-twin/src/features/experience/home/TodayPlan.tsx（新增）
  - web-twin/src/features/experience/home/PlanReview.tsx（新增）
  - web-twin/src/features/experience/home/homePlan.css（新增）
  - web-twin/src/pages/HomePage.tsx（修改：接入 buildTodayPlanState 与 readMinutes，未校准诚实空态、无假 60°/12 分钟/进度环，底部“手套未连接”改为“体验单指动作预览”）
  - web-twin/src/pages/PlanDetailPage.tsx（修改：接入 buildTodayPlanState 与 readMinutes，消除硬编码 40/35/25% 分配，增加当前 vs 候选对比、“暂不采纳”按钮与离线“已存本机生效，待联网同步”提示）
  - web-twin/src/pages/AssistantPage.tsx（修改：保留全部 Codex 分流/安全/偏好逻辑；在 planBlocked 或失效时展示明确只读提示；依据 pill 支持点击展开 inline snippet）

  [共用导出、预览壳与测试]
  - web-twin/src/features/experience/index.ts（修改：导出 G81/C82 与 G72 组件及类型）
  - web-twin/src/dev/experience/g72Fixtures.ts（新增：7 场景合成样例）
  - web-twin/src/dev/experience/PreviewApp.tsx（修改：暴露 G81 预览 | G72 方案 | G61 控制 | G71 报告，G00 保留 ?tab=g00）
  - web-twin/src/dev/experience/preview.css（修改）
  - web-twin/tests/experience/g81GlovePreview.test.ts（新增：4 项单测）
  - web-twin/tests/experience/g72PlanAndHome.test.ts（新增：6 项单测）
```

---

## 二、最小调用示例

```tsx
// G81 / C82：独立四指单指预览（绝不开启 mock_glove / 不连接 BLE / 不计次 / 不落盘）
import { GlovePreview } from "../features/experience";

<GlovePreview
  initialHand={selectedHand}      // "left" | "right"
  initialFinger={1}               // 1=食指, 2=中指, 3=无名指, 4=小指（拇指排除）
  onExit={() => navigate("/")}
/>

// G72：首页今日方案与方案详情/差异审阅
import { PlanReview, TodayPlan } from "../features/experience";
import { buildTodayPlanState, computePlanDiffRows } from "../training/planTasks";

const planState = buildTodayPlanState({
  hand: selectedHand,
  baseline,
  adoptedPrescription,
  handRecords,
  todayRecords,
  preferredMinutes: readMinutes(selectedHand),
});
<TodayPlan data={planViewData} onIntent={handleIntent} />
<PlanReview data={reviewViewData} onIntent={handleIntent} onRequestLighter={handleLighter} />
```

---

## 三、R2 截图核验（390×844）

目录：`dev-docs/report/gemini/`

| 截图文件 | 大小 | 场景与核验要点 |
|---|---:|---|
| `g81-preview-right-index-390x844.png` | 371,154 B | 右手 · 食指，3D 手模带五色关键点，`动作预览 · 未连接设备`，`中性静止`，`拇指不参与`，`无张力/IMU 传感器数据` |
| `g81-preview-left-ring-390x844.png` | 372,214 B | 左手 · 无名指，切换手别与手指后正常渲染与标注，无水平溢出 |
| `g72-uncalibrated-390x844.png` | 112,815 B | 未校准首页诚实空态，展示 `开始校准` / `先看示范`，无假 `60°` / `12 分钟` / `第 1 关` |
| `g72-plan-review-diff-390x844.png` | 284,766 B | 方案审阅对比态（整页 `scrollH=1035`），当前 vs 候选参数逐行对比，含“减少一点”与“暂不采纳” |

---

## 四、本轮关键行为与修复

1. **四指单指预览边界（G81 + C82）**
   - `GLOVE_PREVIEW_FINGERS = [1, 2, 3, 4]`，拇指（index `0`）及非目标手指角度在所有动作与时间点严格为 `[0, 0, 0]`。
   - 切换手别、切换目标指、点击“停止预览”或退出页面时自动回中静止。
   - 持续显示 `"动作预览 · 未连接设备"`、`"不连接蓝牙、不计次、不保存记录"` 与 `"无张力/IMU 传感器数据"`；WebGL 不可用时回退至 2D `FingerTargetVisual`。
   - `App.tsx` 旧 `previewMock()` 进 `/twin`（开启 `mock_glove`）已移除，统一跳转 `/glove-preview?hand=${selectedHand}`。

2. **首页 / 方案 / AI 助手一致性（G72）**
   - `planTasks.ts` 作为单一真源，基于已采纳处方与偏好时长动态计算任务数量、目标次数与预计分钟数，消除旧硬编码 `剩余关数 × 4` 与 `40/35/25%` 拆分。
   - `PlanDetailPage.tsx` 在存在已采纳方案且有差异时显示前后对比表，并支持“暂不采纳”；离线保存提示明确为“已存本机生效，待联网同步”。
   - `AssistantPage.tsx` 保留 Codex 已接入的分流/安全/偏好逻辑，补充拦截或失效时的明确只读提示，并将 `依据 · ...` 改为可点击展开片段。

3. **单测对齐修正**
   - `web-twin/tests/experience/g72PlanAndHome.test.ts`：对齐 `RehabPrescription` 真实类型（补齐 `targetMode`、`durationSec`、`encouragement`，`gamesIncluded` 使用 `string[]` 而非 `boolean`）。
   - `web-twin/tests/experience/g81GlovePreview.test.ts`：因安全提示条包含 `"不保存记录"`，将子串断言调整为校验 `"不连接蓝牙"`、`"不计次"`、`"不保存记录"`。

---

## 五、已执行的验证结果

| 检查项 | 结果 |
|---|---|
| `npm run lint`（`tsc --noEmit && eslint src tests`） | **通过**（0 errors, 0 warnings） |
| 定向 `vitest`（`coachSafety`、`voiceBridge`、`voiceIntentRouter`、`extensionTracker`、`g61VoiceControls`、`g71SessionReport`、`g81GlovePreview`、`g72PlanAndHome`） | **通过**（8 个文件 / **61 passed**） |
| `npm run build`（`tsc --noEmit && vite build`） | **通过**（`built in 8.49s`，提示 three chunk > 900 kB 为既有构建提示） |
| `python backend/scripts/audit_anonymity.py` | **通过**（255 text files，0 violations） |
| `scripts/sync_web_to_android.ps1 -SkipBuild` | **通过**（48 个文件，5.11 MB 已同步至 `android-app/app/src/main/assets/web-twin`） |
| `gradlew.bat assembleDebug --console=plain --no-daemon` | **通过**（`BUILD SUCCESSFUL in 44s`，`android-app/app/build/outputs/apk/debug/app-debug.apk`，`73,531,189 B`，`2026/12/20 00:01:18`） |

---

## 六、未验证的真机清单（交付前请人工确认）

- 首次安装授权麦克风后的自动启动语音会话行为
- AI 播报中途开口打断与回声消除（AEC）效果
- 痛感 / 不适触发紧急暂停并锁定恢复、停止音频
- App 切后台 / 锁屏后麦克风与音频资源释放及回前台恢复
- 离线 / 弱网时语音降级提示与方案本机保存提示
- `/glove-preview` 在真机 WebGL 上的左右手切换、四指单独屈伸与停止回中流畅度
- 小米 / OPPO 等机型状态栏与全面屏底部手势区遮挡检查
