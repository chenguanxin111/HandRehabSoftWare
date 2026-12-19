# M7 & M8 完成总结 ｜ Claude 接手 M9 & M10 交接说明

> 日期：2026-12-20  
> 基线提交：`60df695`（M6–M8 前期已完成）＋ 本轮 M7/M8 收口改动  
> 状态：**版本 A（可信跟练）核心工程能力已完成，M9 & M10 交给 Claude 开发，M12 暂缓。**

---

## 一、本轮已完成（M7 + M8 收口）

### 1. M7 · C74 服务端归属鉴权、版本化方案与幂等离线确认（T08 / T09）
- **`backend/app/api/auth.py`**：新增 `resolve_authorized_user(authorization, requested_user_id)`。
  - 带 `Authorization: Bearer <token>` 时严格校验令牌与归属，跨账号访问返回 **`403 cross_account_forbidden`**。
  - 无令牌访问已注册账号（`patient01` / `patient02` / `patient03`）返回 **`401 authentication_required`**。
  - 保留匿名临时 ID 兼容既有测试样例。
- **`backend/app/db.py` & `backend/app/models/schemas.py`**：
  - `TaskModeLiteral` / `TaskMode` 新增 `"twin_single_finger"`。
  - `prescriptions` 表幂等迁移增加 `version`、`status`（`candidate` / `adopted` / `revoked` / `superseded`）、`client_event_id`。
  - 采纳确认单调递增版本号并自动将旧生效版标为 `superseded`；相同 `(user_id, prescription_id, client_event_id)` 幂等重放不重复升版；对 `revoked` 方案确认返回 `409`。
  - 新增 `POST /api/agent/prescription/{prescription_id}/revoke`。
- **`backend/app/api/baseline.py`、`sessions.py`、`agent.py`**：全面接入 `resolve_authorized_user`（覆盖 baseline / sessions / replay / delete / prescribe / confirm / revoke / latest / chat / chat/stream / threads）。
- **`web-twin/src/adapters/backendClient.ts` & `storage/cloudSync.ts` & `pages/PlanDetailPage.tsx`**：
  - 所有 `/api/` 请求自动携带云端 Bearer Token；`loginMode === "offline"` 账号严格只存本机、不向云端上传/拉取。
  - 方案离线采纳自动写入按账号隔离的 `pending_confirms` 队列（带唯一 `clientEventId`），联网后幂等补传并处理 `409 revoked`。

### 2. M7 · C73 & C72/G71 保持/休息/时长上限与诚实档案趋势（T05 / T06 / T07）
- **`web-twin/src/training/extensionTracker.ts`**：新增 `restMs`、`maxDurationMs`、`rejectedReasons` 与 `uncountedReasons()`（保持时间不足 / 组间休息中动作 / 追踪中断重置半次）。
- **`web-twin/src/pages/ArchivePage.tsx`**：
  - 移除由总分换算的「临床量表参考（Brunnstrom / FMA-UE）」卡片，替换为诚实的 **「数据来源与采集说明」** 卡片。
  - 新增项目筛选（全部项目 / 五指伸展 / 拇指对指 / 单指屈伸 / 抓取苹果），接入 `ProgressTrend`：仅同手别、同项目且 `>= 2` 条真实视觉记录时绘制趋势，混合筛选时明示 `incomparable`。

### 3. M8 · C81 视觉单指主动屈伸识别、按指校准与生产接线（T11 / T12）
- **`web-twin/src/training/fingerMetrics.ts`**：新增 `assessSingleFingerFrame()`（置信度、目标指 4 关节出框/遮挡、长断层 `>450ms`、单帧跳变 `>42°`、邻指联动观察而不误拦截）。
- **`web-twin/src/training/singleFingerTracker.ts`**：纯确定性 `SingleFingerTracker` 状态机（无 React/DOM 依赖，可直接供 Claude 在 M10 指尖乒乓复用），发出 `ready / flexed / returned / rep_valid / set / done / tracking_lost / rejected`（含 `cycleId` 与 `activeMs`），暴露 `fingerRomRange()` 与 `uncountedReasons()`。
- **`web-twin/src/training/baselineStore.ts`**：新增分手别、分指别 `FingerCalibration`（拒收 `mock_glove` 与行程 `<15°`）及 `deriveSingleFingerThresholds()`。
- **`web-twin/src/training/useTwinTraining.ts`、`pages/TwinTrainingPage.tsx`、`App.tsx`、`pages/HomePage.tsx`、`pages/SettlementReportPage.tsx`**：
  - 路由 `/twin?mode=single_finger&finger=1..4&hand=left|right` 启动视觉单指主动训练（双栏布局、指导手高亮目标指、实时遮挡取景提示、`[i]` 抽屉快切四指、仅真实视觉帧更新按指校准）。
  - 结算页透传真实 `targetFinger` / `uncountedReasons` / `singleFingerRom`，单指任务不凑齐五指雷达图。
  - 首页「今日训练任务」下方提供单指视觉训练入口；**`v1.0手套预览`（`/twin?mode=glove`）保持完全不动**。

---

## 二、交给 Claude 的 M9 & M10 任务与边界

> 建议直接把本节路径和约束发给 Claude。**严禁改动** `v1.0手套预览`（`GloveModel20CCanvas.tsx`、`singleFingerMotion.ts`、`public/glove-20c.json`）以及已通过验证的鉴权/同步协议（除非以向后兼容方式扩展）。

### 任务 1 · M9（AI 康复助手可操作五类卡片与个人记忆）
1. **C91 · 决策与五类结构化卡片**（`safety | calibration | task | knowledge | review`）
   - 扩充 `backend/knowledge/` 文档元数据（出处、适用条件、排除条件、审核状态、版本、动作引用），先按适用条件过滤再 BM25 检索。
   - 在 `backend/app/agent/coach_service.py`、`triage.py`、`prescription_engine.py` 与前端 `offlineAgent/ruleAssistant.ts` 复用同一套五类卡片与风险断言。
   - 升级 `web-twin/src/pages/AssistantPage.tsx`（G91/G92）：回答、引用和可操作按钮同源；点击启动前再次校验最新状态与风险拦截，禁止从任意 LLM 文本解析命令。
2. **C92 · 个人长期记忆与下次调整**
   - 在后端 SQLite（`backend/app/db.py`）与前端（`web-twin/src/storage/coachPreferences.ts`）记录明确表达的偏好、不适原因（节奏太快 / 取景失败 / 时间不足 / 身体不适）、时间与可撤回/删除状态。
   - 下次建议明示依据，支持拒绝、清除、关闭记忆及切账号完全隔离。

### 任务 2 · M10（指尖乒乓新玩法 & 果园体验优化）
1. **C101 · 共享训练会话**
   - **直接复用** `web-twin/src/training/singleFingerTracker.ts` 的 `SingleFingerTracker` 与结构化事件（`cycleId` / `activeMs` / `ready` / `flexed` / `returned` / `rep_valid` / `tracking_lost`）。
   - 支持单指跟练与指尖乒乓之间无缝切换，继承同一任务的已完成次数、有效时长与风险暂停状态；每个 `cycleId` 只记一次有效次数。
   - 苹果果园（`OrchardHarvestGame.tsx`）保持整手抓放语义，不承接单指任务次数。
2. **G101–G103 · 指尖乒乓玩法与果园打磨**
   - 新增 `web-twin/src/games/` 下的慢速单人固定落点、球等人指尖乒乓页面，并在 `App.tsx` / `routes.ts` 挂载（如 `/table-tennis`）。
   - 球在空中丢手 / 暂停 / 切后台时立即冻结（不突跳、不扣分、不追补回合）；提供关音效与减少动画开关；苹果游戏优化吸附与抓放反馈，确保相机与字幕不遮挡关键目标。

### 可直接复用的关键接口
- `SingleFingerTracker`：`web-twin/src/training/singleFingerTracker.ts`
- `FingerCalibration` / `deriveSingleFingerThresholds`：`web-twin/src/training/baselineStore.ts`
- `resolve_authorized_user`：`backend/app/api/auth.py`
- `TrainingView` / `IntentEvent`：`web-twin/src/types/experience.ts`
- `confirmCloudPrescription` / `queuePendingPrescriptionConfirm`：`web-twin/src/adapters/backendClient.ts` & `storage/cloudSync.ts`

### 必须保留的回归底线
- 比赛严格匿名（零真实姓名/学校/GitHub 用户名），提交前运行 `python backend/scripts/audit_anonymity.py`。
- 零密钥泄漏；`tension5`/`imu` 在视觉模式下恒为 `null`；`mock_glove` 绝不进入基线、档案、统计或云同步。
- 完成后运行：`backend pytest -q`、`web-twin npm run lint`、`npm test`、`npm run build`。
