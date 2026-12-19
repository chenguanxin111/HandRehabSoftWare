# M6–M12 模块接口与验收清单

[开发总计划](./M6-M12-development-roadmap.md) · [Gemini 任务书](./M6-M12-gemini-handoff.md)

**状态**　下列 v1 是拟交付的模块接口与测试方案。现有 API 和 UI 尚未实现这些新增能力。示例只用于软件测试，不能作为练习剂量或医疗建议。新文件名是建议路径，正式落盘后的共享类型和通过校验的样例为双方实现依据。

## 1. C00 要交给 Gemini 的内容

| 路径 | 维护人 | 交付物 |
|---|---|---|
| `web-twin/src/types/experience.ts` | Codex | 只读界面快照、允许操作、游戏事件及组件公共 props |
| `web-twin/src/dev/fixtures/experience.ts` | Codex | `empty`、`active`、`wrongHand`、`lost`、`safetyPaused`、`offline`、`preview`、`pendingSync`、`revoked`、`complete` 共十个具名合成场景 |
| `protocol/samples/rehab-v2/` | Codex | 任务和结果 JSON 样例、拒绝案例、语音回执和风险问句，供多端契约测试使用 |
| `web-twin/src/dev/experience/` | Gemini | 状态切换、交互预览和回调日志，仅使用合成数据 |

模块接口 v1、训练任务数据 v2 和原有手部帧 v1 独立演进。C00 先交最小展示类型和样例，C73 补齐任务与结果校验。增加字段先补缺失样例。破坏性修改显式升版，Codex 更新适配器，Gemini 更新消费者后一起合并。

### 1.1 最小界面约定

```ts
type Hand = "left" | "right"
type TargetFinger = 1 | 2 | 3 | 4
type Phase = "idle" | "calibrating" | "ready" | "running" | "resting"
  | "tracking_lost" | "paused" | "safety_paused" | "ended"
type ViewMode = "guided" | "table_tennis" | "orchard" | "glove_preview"
type Intent = "calibrate" | "adopt" | "decline" | "start" | "pause"
  | "request_resume" | "end" | "mute" | "unmute" | "change_view"
  | "change_hand" | "repeat_demo" | "feedback" | "change_engine"
type TrainingView = Readonly<{
  sessionId: string | null
  revision: number
  hand: Hand
  finger: TargetFinger | null
  view: ViewMode
  phase: Phase
  sourceLabel: string
  hint: string
  goalLabel: string | null
  completedReps: number | null
  targetReps: number | null
  remainingMs: number | null
  tracking: "unknown" | "ready" | "wrong_hand" | "lost"
  engine: "realtime" | "cascade" | "local" | "off"
  voice: "off" | "connecting" | "listening" | "speaking" | "fallback" | "unavailable"
  allowed: readonly Intent[]
}>
```

这是组件设计草案。实现复用 `TrainingHand` 和 `FourFinger`，不重复定义相同领域类型。单指任务的目标索引固定为 1 食指、2 中指、3 无名指、4 小指。既有对指任务仍可使用拇指。未知与零区分，预览的次数和剩余时间为空。控制面板接收 `snapshot` 和 `onIntent`，事件附当前会话、revision、intent 和相关载荷。每种意图用判别联合限制载荷。危险状态下本地暂停与结束始终可用，不依赖网络或旧版本回执。

- **计划组件**　接收已生效任务、候选版本、变化摘要和允许操作。未确认按钮只发意图，不能自行改变生效状态。
- **助手组件**　卡片含 `cardId / kind / title / summary / evidence / actions / expiresAt`，kind 为 `safety | calibration | task | knowledge | review`。引用和操作均允许为空。卡片点击后按当前账号、任务和风险状态再校验。
- **指导手**　接收手别、目标指、动作阶段、动画进度、可选目标轮廓。预览姿态仅驱动展示模型，不能回灌手部采集器。预览的弯曲、伸展和回中是局部动画操作。
- **游戏**　Codex 发布 `{sessionId, taskId, eventId, cycleId, activeMs, kind}`。kind 为 `ready | flexed | returned | rep_valid | tracking_lost | frozen | reset`。只有控制器能生成 `rep_valid`。Gemini 只回传 `{sessionId, cycleId, outcome: "hit" | "miss" | "cancelled"}` 及玩法偏好。游戏分按回合去重，训练数按有效循环去重。重挂载先读快照，不回放旧击球。活动时钟由控制器提供。

### 1.2 方案与结果

| 对象 | 关键字段与约束 |
|---|---|
| Plan | `schemaVersion=2, planId, version, handedness, status, validUntil, evidenceRefs, tasks[]`。服务端会话决定归属，旧版 prescriptionId 保留映射，版本只增不减 |
| Task | `taskId, action, finger, allowedViews, allowedSources, calibrationId, ruleVersion, targets, sets, repsPerSet, holdMs, restMs, durationSec`。action 区分整手开合、对指、单指和整手抓放。不同动作使用不同判定参数，单指目标必填，预览不属于可执行任务 |
| Execution | `sessionId, planId, version, taskId, snapshot, startedAt, phase, activeMs, completedReps`。开始后锁定，切换兼容玩法沿用原会话。减量经确认产生新版，不能覆盖进行中的参数 |
| Result | `sessionId, taskId, version, source, quality, completedReps, rejectedReasons, activeMs, stopReason, feedback, syncStatus`。结束与上传幂等，缺失通道为 null。单指结果可用新结构，只测一指不凑齐五指评分 |
| Feedback | `fatigue, discomfort, mood, preferredView, wantsAgain, note, recordedAt` 分别可空，可更正或撤回。清除记忆后不能再作为推荐依据 |

**版本流程**　候选生成并存档 → 拉取待确认版 → 本人接受、拒绝或请求修改 → 开始时锁定 → 结束时保存实际量 → 下次复盘。现有 `/api/agent/prescribe`、`/confirm`、`/prescription/latest` 保持兼容，新增版本化接口时用契约测试覆盖旧端。过期或撤回不能开始，版本冲突返回最新可核对状态，离线事件附唯一 ID。只读回看与执行权限分别判断。

### 1.3 暂停与语音

| 事件 | 状态与允许的结果 |
|---|---|
| 关麦或“安静一下” | 停止陪伴采集及播报，训练继续。仅静音播放的功能须与关麦明确区分 |
| AI 播报时用户开口 | 清空待播音频，保留训练阶段，等待语义结果。关掉旧回合后丢弃迟到音频 |
| 触屏暂停或识别“先停一下” | 立即冻结活动时钟、计次、休息倒计时、游戏和自动结算。保留已完成量，丢弃半次动作。恢复需要本人操作和重新就位 |
| 风险反馈 | 进入 safety_paused，取消旧卡、提示音、模型音频与延时任务。首版只允许结束、记录、求助和安全复核，不能通过游戏或换手恢复 |
| 错手、遮挡或丢帧 | 停止采样计次并提示取景，重新就位后从准备位开始。风险或手动暂停优先，恢复画面不能解除暂停 |
| 退出、切账号或已结束 | 释放采集器和播放资源，拒绝上次会话回调。结束原因只落一次 |

**应用内命令约定**　后端将工具请求转成 `ui_command(sessionId, commandId, revision, action, payload)`。客户端验证会话、状态和白名单，再回复 `command_ack(commandId, status, resultingPhase)`，status 为 `applied | pending_confirmation | rejected | expired`。重复 ID 复用回执，只有 applied 能宣称已执行。当前会话的紧急暂停不被一般版本竞争延误。旧会话命令不能影响新会话。控制器接收触控和转写事件时可本地暂停，云端回执不作为本地暂停前提。语音识别依赖上游时不能承诺离线识别。

**链路选择**　授权且配置可用时尝试实时。级联依赖后端 ASR 等服务，完全断网时显示本地能力。关麦状态跨切换保持。轮转和重新连接仅交接最少上下文，不发送原始病史、逐帧视频或其他账号记录。

## 2. 验收矩阵

初始状态全部为**待执行**。Codex 负责自动化和合并后的端到端复验，Gemini 负责组件、动画和布局，团队配合实机与试用。编号用于双方报错和复测，不能因某个环节未运行就标记整项通过。

| 编号 | 操作或输入 | 预期与留证 |
|---|---|---|
| T01 | 无记录问“想要训练方案”“不痛，给我一个训练方案”“我只能练食指，今天只有3分钟” | 不编造 40° 或弱指，不把明确否定判成当前疼痛。识别手指和时间，无基线给校准选项。保存结构化结果 |
| T02 | “手疼，还能继续训练吗？”“手麻，可以热敷吗？”“手指发麻，还能热敷吗？”并点击历史训练卡 | 三种均阻止冲突行动。普通、流式、离线、语音路径不输出热敷倒计时或鼓励继续的内容。检查首段输出和最终状态 |
| T03 | 半次屈曲时先关麦再暂停，暂停后继续输入完整轨迹，触发延迟回调、切手和重连 | 关麦不暂停。暂停后有效时长、次数、游戏分、播报、结算不前进。风险锁保持，普通恢复须重新就位 |
| T04 | 对新老账号执行仿真、预览、混合来源和退出，分别检查点保存前后及重启后 | 对比基线、档案、待上传队列、推荐上下文和统计。没有新增真实记录，不明历史项只读并标待校准 |
| T05 | 空帧、单指、普通练习、跨任务比较和未填写反馈 | 不生成虚假五维分、临床分期、缺指判弱、默认情绪或不可比进步值。普通训练不覆盖正式基线 |
| T06 | 合成开合轨迹从 15° 到 55° 再回 15°，每段稳定时间超过两任务保持要求，分别配置 48° 和 68°，返回阈值相同 | 低目标计一次，高目标计零次。首页、方案、语音、计次、报告版本相同。只用于软件测试 |
| T07 | 分别改变保持时间、组次、休息、任务时间上限，录入不完整动作 | 短保持不计，组间休息不补记，到上限单次结束。详情、下一任务和剩余时间有一致依据 |
| T08 | 离线采纳、重启、重复补传、云端新版本与撤回，切账号和左右手 | 候选与生效版不同。重复事件只写一次，冲突可见。旧会话不能改新账号。收到撤回阻止继续 |
| T09 | 旧方案、缺字段样例、过期候选、跨账号查询、无凭证确认、修改客户端参数 | 旧档案可回看。缺依据不可直接启动，越权被拒绝。协议和端云结果一致，迁移副本可恢复 |
| T10 | 左右手各四指逐项预览弯曲、伸展、循环中切指并停止 | 只动目标指，拇指不参与。无 BLE 请求、自动开麦、传感器假值、报告或同步副作用 |
| T11 | 单指轨迹含抖动、保持不足、遮挡、错手、长间隔、邻指随动和完整返回 | 逐段输出计数及未计原因，不能跨丢帧拼接半次。用人工标注对照报告各指误计与漏计 |
| T12 | 手机视觉校准后跟练，切换前后摄像头与横竖屏，复测开合、对指、苹果和回放 | 手别、朝向、目标与提示一致，原功能可用。保存实机型号及画面，未测指别单列 |
| T13 | 模拟上游正常、未授权、工具超时、重复命令、过期回执、换手待确认 | 只读本人数据。无成功回执不得口头声称已执行。无电控动作，重复命令只执行一次 |
| T14 | 真机免提与耳机下开口打断、短促“停”、轻声、旁人说话、权限拒绝、退后台 | 清旧缓冲且不串音。逐条核对漏停、误打断、回声、麦克风释放和屏幕暂停。记录转写与状态时间差，日志不含原话 |
| T15 | 分别模拟未配置、握手超时、配额耗尽、连续断线、后端不可用、主动关麦和重新联网 | 级联可用才切级联，离线只保留本地提示与触控，不能抢麦。分别计握手等待和判定失败到新状态可用的耗时 |
| T16 | 超过 8 轮对话，在轮转前后注入暂停、迟到音频和网络抖动 | 无重复命令，不丢暂停和任务。对比静音门控开关下短语漏识别、每轮实际用量和首音延迟 |
| T17 | 对照固定模板和助手处理相同的空历史、限制、问动作、问报告、调整与风险案例 | 记录是否满足约束、引用是否存在、按钮能否执行和需要几次纠正。五类卡均有示例和无证据状态 |
| T18 | 本人反馈“喜欢打球但太快”，重启后查看建议，随后拒绝、删除偏好并切账号 | 推荐慢速或安静跟练，解释来源。可拒绝，删除后不引用旧偏好，不能自动增加动作要求 |
| T19 | 同一组动作分别跟练、全部命中、全部漏接、中途换玩法，重放相同事件 ID | 四次运行有效动作数相同。命中数可不同，切换时不重复计数，不增加任务量 |
| T20 | 球在空中时丢手、暂停、退后台再返回，查看苹果吸附与释放 | 球不突跳、不扣分、不追补回合。苹果与单指任务互不累计。卸载后无残留动画、声音或计时 |
| T21 | 小米、OPPO 分别安装同一构建，按冷启动、权限、网络切换、旋转、耳机和后台路径复测 | 记录真实机型、系统、网络、音频路由、启动耗时、帧时间、资源占用、触屏中断次数与失败步骤 |
| T22 | 无操作提示完成开始、暂停、结束与找回报告。比较同任务量的游戏和跟练 | 记录独立完成数／尝试数、所需协助、第一处卡点、本人喜好、下次选择。区分健康志愿者和目标用户 |
| T23 | 三个合成用户与不同复核权限登录，查看详情、发送、拒绝、采纳、撤回、回传 | 复核者仅见授权范围。演示标记持续可见。每一步能对应同一用户、计划版本和审计事件 |
| T24 | 添加重复会话、演示记录、不同算法版本、撤回授权及小样本分组 | 核对独立用户数与分母。无权、过小或不可比组不展示，合成演示与正式统计分离，个人助手不引用他人记录 |
| T25 | 在隔离数据集演练一次教学优化、回退和旧版恢复，检查发布包 | 对比同口径结果，保留策略版本与回退记录。包中无密钥、个人身份或演示入口，未完成功能如实标注 |

**建议内部目标**　T01–T05、T08–T09、T13 和 T23–T24 范围内的危险提示、误继续、越权和演示混入缺陷应清零后再开放对应能力。T14–T16 的首次试验目标为稳定网络下语句结束到首音中位数小于 1 秒，失败判定后切换至可用回退状态不超过 2 秒，握手最长等待 4 秒单列。分别报告每种设备和链路的样本量、失败数、中位数与 P95，样本太少时列原值。上述为目标，不能当作已达标或医学指标。语音不稳时保留级联或本地方式发布。

## 3. 工程检查与记录

在 `handrehab2027/` 根目录运行。以下是开发阶段命令，计划编写阶段不构建、不刷新资产、不部署。后端测试使用隔离测试库和模拟供应商，真实云端联调另行记录。

```powershell
git status --short
git diff --check
Push-Location .\backend
try {
    .\.venv\Scripts\python.exe -m pytest -q
    if ($LASTEXITCODE -ne 0) { throw "Backend tests failed" }
} finally { Pop-Location }

Push-Location .\web-twin
try {
    npm run lint
    if ($LASTEXITCODE -ne 0) { throw "Web lint failed" }
    npm test
    if ($LASTEXITCODE -ne 0) { throw "Web tests failed" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "Web build failed" }
} finally { Pop-Location }

python .\backend\scripts\audit_anonymity.py
if ($LASTEXITCODE -ne 0) { throw "Anonymity audit failed" }
```

仅由 Codex 在集成阶段执行下列步骤。同步脚本会重建 Android 离线 Web 资源目录，先确认这是当前成功构建的 dist 且目标目录没有人工改动。

```powershell
.\scripts\sync_web_to_android.ps1 -SkipBuild
Push-Location .\android-app
try {
    .\gradlew.bat testDebugUnitTest assembleDebug --no-daemon
    if ($LASTEXITCODE -ne 0) { throw "Android build or tests failed" }
} finally { Pop-Location }
```

每轮记录模板如下，自动化通过与实机通过分别填写。

| 任务与用例 | 构建或版本 | 输入与设备 | 预期 | 实际 | 状态 | 证据路径 | 修复负责人 |
|---|---|---|---|---|---|---|---|
| 例如 C73 / T06 | 待填 | 合成轨迹 | 1 次／0 次 | 待填 | 待执行 | 待填 | Codex |

状态限于待执行、通过、失败、待真机、跳过并注明原因。录屏和截图使用匿名样例，不附密钥、原始患者音频或可识别的健康数据。
