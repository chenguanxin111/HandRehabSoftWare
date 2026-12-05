# Milestone 3 执行计划：趣味游戏（抓取苹果）、端侧五维结算与本地档案（纯单机闭环）

- **前置阅读**：[01-architecture-and-protocol.md](../01-architecture-and-protocol.md)、[M2-mobile-offline-vision-twin.md](./M2-mobile-offline-vision-twin.md)
- **参考设计稿**：`docs/UIdesign/ai_raozhirou_p03_game_training.svg`、`docs/UIdesign/AI绕指柔_P04_训练结算报告.svg`、`docs/UIdesign/ai_raozhirou_p05a_ai_chat.svg`、`docs/UIdesign/ai_raozhirou_p05b_plan_detail.svg`、`docs/UIdesign/ai_raozhirou_p06_archive.svg`
- **目标**：在不启动后端服务器、不调用外部大模型 API 的前提下，把手机端 App 打磨成**完整可交付的纯单机产品闭环**：上线 **P03 抓取苹果趣味游戏**、**端侧 TS 五维生物力学评估引擎**、**P04 训练结算报告**、**P06 本地康复档案与 3D 回放**，以及 **P05a/P05b 离线规则版方案与科普交互界面**。

---

## 1. 任务范围与新增模块（全部位于 `web-twin/`，复用既有 Android 宿主）

```text
web-twin/src/
├── games/
│   └── OrchardHarvestGame.tsx       # P03 抓取苹果游戏（实时手模驱动 + 果园场景 + 进度/鼓励反馈）
├── evaluator/
│   ├── fiveDimEvaluator.ts          # 端侧纯 TypeScript 五维生物力学评估引擎 + 临床量表启发式映射
│   └── syntheticTrajectories.ts     # 标准合成测试轨迹（用于 Vitest 单元测试）
├── storage/
│   └── localArchive.ts              # IndexedDB（帧序列回放）+ LocalStorage（报告/基线/当前方案）
├── offlineAgent/
│   └── ruleAssistant.ts             # 离线规则版方案微调、动作答疑与晨僵热敷指南生成器（M4 接云端无缝替换）
├── pages/
│   ├── SettlementReportPage.tsx     # P04 训练结算报告（五维雷达图 + 建议 + 轻量化主观疲劳反馈）
│   ├── AssistantPage.tsx            # P05a AI 康复助手（离线规则引擎支撑交互）
│   ├── PlanDetailPage.tsx           # P05b 个性化康复方案详情与采纳同步
│   └── ArchivePage.tsx              # P06 康复档案（汇总卡 + 4周趋势 + 量表参考 + 历史记录 3D 回放）
└── tests/
    ├── fiveDimEvaluator.test.ts
    └── localArchive.test.ts
```

---

## 2. 详细功能与视觉设计规范

### 2.1 P03 趣味游戏：抓取苹果（`OrchardHarvestGame.tsx` 对齐 `p03` 设计稿）
- **明确边界**：《抓取苹果》是独立的游戏化训练模块（区别于 P02 数字孪生中的五指伸展/对指捏合），可由 P01“今日康复方案”里的 `抓取苹果` 卡片直接进入，或在训练模式中切换。
- **视觉与交互设计（严控小字，保持沉浸感）**：
  - 深色森林/果园夜色沉浸舞台（`#0F172A` 基调），复用 M1 的 `HandRig3D` 作为玩家手部，苹果以圆润 3D 果实呈现在手前上方。
  - **顶部单行鼓励胶囊**：动态给出简短单行反馈（如 `手掌再握紧一点，太棒了！`），不过度打扰。
  - **大号视觉反馈**：达标时苹果落入果篮并触发简洁 `+1 达标` 动效（`#10B981`）；顶部/底部以大数字展示 **`8 / 12`** 已摘苹果计数与当前屈曲角 **`68°`**（外加 `已达标` / `继续握紧` 短胶囊）。
  - **动作判定**：四指平均近端+中端屈曲角达到处方目标（默认 `65°`）并保持 `500ms` 判定抓住果实，随后手掌张开（`< 25°`）完成放果入篮记 1 分。
  - **底部双按钮**：`暂停`、`结束并结算`（触发端侧五维评估并跳转到 P04）。

### 2.2 端侧五维生物力学评估引擎（`fiveDimEvaluator.ts`）
针对 M2/M3 录制的会话帧数组 `frames: HandStateFrame[]`（过滤 `confidence < 0.3`）、个人基线（如有）和 `taskMetrics`，确定性输出严格对齐 `FiveDimAssessment` 结构的评分（0~100）：

1. **活动度（`rom`）**：统计 5 指有效屈伸行程（95分位减5分位）与个人基线/参考范围之比，计算每指状态色 `["green" | "yellow" | "red"]` 及最弱手指 `weakestFinger`。
2. **流畅度（`smoothness`）**：基于 15 维关节角序列时间差分计算角速度、角加速度及归一平滑度（平滑正弦动作 `>= 85`，顿挫锯齿显著扣分）。
3. **协同性（`synergy`）**：整手模式（五指伸展/抓取苹果）计算四指屈伸步调一致性；对指模式下计算“目标指活动量 / 非目标指伴随弯曲量”分离比。
4. **抗代偿（`compensation`）**：统计 `wristPos` 位移方差与 `palmQuat` 异常大角度翻转，外加 4~12Hz 高频微颤能量惩罚。
5. **完成度（`completion`）**：基于目标达标次数/总目标数及有效保持占比计算。
- **临床量表参考启发式映射（`clinicalRef`）**：基于 `overall` 与 `rom/synergy` 映射展示 `Brunnstrom 分期` 与 `FMA-UE 参考分（/66）`；**界面不铺开大段声明文字，仅在卡片右上角保留 `ⓘ` 图标弹窗说明“运动学启发式参考，非医疗诊断”**。

### 2.3 P04 训练结算报告（`SettlementReportPage.tsx` 对齐 `p04` 设计稿）
- 浅色卡片页面：
  - **顶卡**：大号 `85 /100` 综合分 + 较上次对比胶囊（如 `↑ 较上次 +6 分`）+ 一句简短正向鼓励（如 `中指更灵活了！`）。
  - **五维雷达图卡**：右侧简洁小胶囊 **`视觉评估`**（点击可弹出完整数据诚实弹窗，告知未接入张力通道）；SVG 渲染清晰五维雷达图 + 底部 `重点：中指` 徽章。
  - **康复建议卡**：展示 3 条精简短句（每条不超过 15 字，如 `保持当前强度，每日 2 组` / `加强中指单指伸展训练` / `练后温水热敷 5 分钟`）。
  - **轻量化主观校准**：在“同步至康复档案”前提供紧凑的一行表情/疲劳度点选（1~5 级，可跳过），用于记录体感疲劳并微调下次推荐强度。
  - **双操作按钮**：`问问 AI 助手`（跳转 P05a 带入本次报告上下文）、`同步至康复档案`（写入 `localArchive` 并标记 `syncStatus: "local_only"`，提示已保存本地档案并跳转 P06）。

### 2.4 P06 本地康复档案与 3D 动作回放（`ArchivePage.tsx` 对齐 `p06` 设计稿）
- **顶部 3 格汇总**：`累计训练`（次）、`总时长`（分）、`当前评分`（分）。
- **康复趋势卡**：展示近期评分曲线与进步幅度（如 `↑ +22%`），支持 `近4周` / `全部` 切换。
- **临床量表参考卡**：并排展示 `Brunnstrom` 分期与 `FMA-UE 参考`（带 `智能映射` 胶囊与 `ⓘ` 说明）。
- **近期训练列表 + 3D 动作回放**：列出历史训练记录（如 `今日 · 抓取苹果` / `昨日 · 五指伸展` + 分数）；**点击任意记录即可打开精简版 3D 动作回放弹窗**（复用 M1 的 `HandRig3D` 与 `ReplayBar`，从 IndexedDB 读取帧序列回放）。

### 2.5 P05a / P05b 离线基础版界面（`AssistantPage.tsx` & `PlanDetailPage.tsx`）
- 严格复刻 `p05a`（快捷标签 `方案微调` / `动作答疑` / `饮食护理`、对话气泡、嵌入式 `4周个性化康复方案` 卡片、`晨僵缓解与热敷指南` 科普卡片、底部输入与语音入口）和 `p05b`（周期/频次、阶段目标、每日训练时间条、`采纳并同步至首页`）。
- 在 M3 阶段由本地 `ruleAssistant.ts` 结合用户刚才的 `localArchive` 五维报告给出真实、贴合弱势手指的离线规则回复与可采纳方案（顶部在线状态胶囊清晰标注 **`离线基础模式`**），点击 `采纳并同步至首页` 后立即持久化并刷新 P01 的“今日康复方案”；待 M4 接入后端后自动无缝升级为云端 RAG + 大模型服务。

---

## 3. 验收标准与验证命令

1. **端侧评估与本地存储单元测试**：
   ```powershell
   cd handrehab2027/web-twin
   npm run lint
   npm test
   ```
   - `fiveDimEvaluator.test.ts`：覆盖理想轨迹（五维均 `>= 85`）、受限手指轨迹（识别正确 `weakestFinger` 且置红/黄）、高频抖动轨迹（`smoothness` 与 `compensation` 明显下降）、伴随代偿轨迹（对指 `synergy` 明显扣分）4 组测试用例全部通过。
   - `localArchive.test.ts`：验证会话保存、4 周趋势聚合、方案采纳持久化及 `syncStatus: "local_only"` 标记。
2. **构建同步与 Android 打包**：
   ```powershell
   cd handrehab2027/web-twin
   npm run build
   cd ../..
   .\handrehab2027\scripts\sync_web_to_android.ps1
   cd handrehab2027/android-app
   .\gradlew.bat assembleDebug
   ```
3. **真机纯单机全闭环验收**：
   - 完全断网状态下，从 **P01 首页** -> 进入 **P02 五指伸展/对指捏合** 或 **P03 抓取苹果** 真实做完一组动作 -> 点击结算弹出 **P04 五维雷达图报告** -> 保存到 **P06 本地档案** 并点击回放刚才的 **3D 动作录像** -> 进入 **P05a/P05b** 采纳调整后的方案并确认 **P01 首页卡片随之更新**。
   - 视觉走查确认：所有界面保持与 `docs/UIdesign/` 一致的清爽留白，无密集小字堆砌。
