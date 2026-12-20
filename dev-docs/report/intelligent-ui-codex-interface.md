# Intelligent UI 前端扩展与 Codex 接口对接说明

> **协作边界**：本次改动仅涉及 `web-twin/src/pages/AssistantPage.tsx`、`web-twin/src/components/intelligentUi/*`、`web-twin/src/styles/intelligent-ui.css` 与新增单测，**未修改** `backend/`、`protocol/`、`android-app/` 及核心客户端/同步模块。

## 一、前端已扩展的 `VisualId`（共 11 张精绘参数化 SVG）

在原有 7 张基础上新增 4 张，前端渲染器已就绪：

| `visualId` | 用途 | 建议可选参数 (`params`) |
|---|---|---|
| `rehab_pathway_flow` | 康复方案 / 阶段流程图（热身唤醒 → 专项跟练 → 趣味巩固） | `stage: 1 \| 2 \| 3` |
| `daily_session_rhythm` | 单次训练时间分配节奏条（20% / 60% / 20%） | `hand` |
| `recovery_pacing_rhythm` | 练休平衡波浪节奏图（适度微酸 → 歇一歇 → 循序再来） | `hand` |
| `five_finger_hand_map` | 解剖手部五指状态彩色图（舒展/待加强/需关注） | `hand`、`finger`、`fingerStatus[5]` |

## 二、建议 Codex 后续在后端同步的 3 个轻量接口点

1. **`schemas.py` 扩展枚举与可选字段**
   - 在 `VisualIdLiteral` 中补充上述 4 个新值。
   - 在 `VisualParams` 中补充可选字段 `stage: Literal[1, 2, 3] | None = None` 与 `fingerStatus: list[FingerStatusLiteral] | None = None`。
   - 在 `MetricSpotlightBlock` 中补充可选字段 `fingerStatus: list[FingerStatusLiteral] | None = None`（由真实 `assessment.fingerStatus` 回填，供报告卡片直接内联彩色手部状态图）。

2. **规则拦截分支与语音回合补充 `uiBlocks`（可选）**
   - 目前 `共用肌腱/邻指联动`、`丢手/取景失败` 等高频问题在后端 `_check_turn()` 直接短路返回规则文本（未走 LLM），因此 `uiBlocks` 为空。前端已通过独立适配层 `web-twin/src/components/intelligentUi/uiBlockAdapter.ts` 自动补图与 2 轮冷却。
   - 后续 Codex 重构后端 RAG / 智能决策后，若直接在对应响应里下发 `uiBlocks`，前端会自动优先采用后端下发的 `uiBlocks`，无需改前端逻辑。

3. **安全与隐私约定**
   - 安全停练 / 疼痛 / 麻木 / 抽筋回合前端已强制不渲染非安全插画卡，也不再弹出“下次还记得吗？”的记忆确认框。
   - `metric_spotlight` 的 `fingerRom` 与 `fingerStatus` 必须来源于真实视觉记录（无真实数据时不输出）。
