# M6 阶段交接文档：项目背景与 `qwen-audio-3.1-realtime-flash` 实时语音双链路改造方案

> 更新日期：2026-12-19  
> 适用分支：`main`（上一推送提交：`1a3be4e`；本轮新增 `LongCat-2.6-Flash-Preview` 接入）  
> 适用目录：`handrehab2027/`（严禁修改同级遗留目录 `docs/`、`swcontest_docs/`、`HandRehab_version2026/`）  
> 本文档定位：供后续负责**实时语音改造**的协作 Agent（如 GPT）直接接手开发，无需翻阅历史对话即可完整掌握项目背景、现状、架构决策、成本红线与分阶段落地方案。

---

## 一、项目背景与必须遵守的红线

### 1.1 项目定位
- **产品名称**：**AI 绕指柔（`HandRehab2027`）**，参加第二十届软件创新大赛 AI+健康赛道。
- **核心形态**：不依托实体康复手套的初版全栈软件，包括：
  1. **端侧 App（`android-app/` + 离线打包的 `web-twin/`）**：手机后置/前置摄像头通过 MediaPipe `worldLandmarks` 实时识别 15-DOF 手部姿态，驱动 3D 仿生数字孪生手完成评估、规范跟练（五指伸展、拇指对指）与趣味游戏（果园抓苹果），并预留实体手套数据源接口（`BleGloveHandSource` / `MockGloveHandSource`）。
  2. **云侧智能体与中枢后端（`backend/`）**：FastAPI + SQLite + 中文 BM25 RAG + OpenAI 兼容大模型网关 + 语音代理，提供处方生成、多轮康复问答、五维评估重算与实时语音陪伴。

### 1.2 工程红线（不可违背）
1. **严格竞赛匿名**：所有代码、注释、文档、示例数据、UI 文案中**严禁出现**高校、学院、导师或成员真实姓名、个人 GitHub 用户名（统一使用 `com.handrehab.twin`、`HandRehab2027`、`AI 绕指柔`、`团队`、`开发者`）。每次提交前必须执行：
   ```bash
   python handrehab2027/backend/scripts/audit_anonymity.py
   ```
   必须输出 **0 违规**。
2. **数据诚实**：纯视觉模式（`vision_rear` / `vision_front`）必须保持 `HandStateFrame.tension5 = null`、`imu = null`，严禁编造缺失传感器数据；临床量表映射（Brunnstrom / FMA-UE）须标注为非医疗诊断的运动学启发式参考。
3. **密钥零硬编码 / 零入 APK**：`DASHSCOPE_API_KEY`、`LLM_API_KEY`、`LLM_FALLBACK_API_KEY` 仅保存在 git 忽略的 `handrehab2027/backend/.env` 中，**所有云端语音/LLM 连接必须由后端代理注入密钥**，严禁打入 APK 或前端 bundle。
4. **机型兼容**：开发调试机型为小米（HyperOS），比赛交付机型为 **OPPO（ColorOS）**。所有录音、播放与权限调用均使用 Android 标准 API（`AudioRecord` / `AudioTrack` / `AcousticEchoCanceler`），严禁依赖厂商私有语音服务。
5. **服务器隔离**：腾讯云 4C4G 主机（`ssh tencent`，`134.175.40.66`）上存在其他业务服务（3000、8000 等）。`handrehab-backend.service` 仅监听 `127.0.0.1:8090`，由 Nginx `location ^~ /handrehab/` 反向代理对外暴露。**严禁改动其他服务或无关 Nginx 路由**。

---

## 二、当前系统现状与核心代码索引

### 2.1 三端目录结构
| 目录 | 技术栈 | 当前状态 |
| :--- | :--- | :--- |
| `handrehab2027/web-twin/` | React 18 + TS + Vite + Three.js / R3F + W3C WebXR GLB 手模 | P01~P05 全部跑通；P02 已升级为竖屏上下/横屏左右双分屏 + 3D 规范指导手（五指分色关键点）+ 轻气泡语音交互 |
| `handrehab2027/android-app/` | Kotlin + Jetpack Compose + CameraX + MediaPipe `worldLandmarks` + `WebViewAssetLoader` | 支持横竖屏动态相机旋转、16kHz 单声道 `AudioRecord` + 端侧 VAD、系统离线 TTS 兜底、动态 PiP 锚定槽 |
| `handrehab2027/backend/` | FastAPI + SQLite + 中文 BM25 RAG + `openai` + `websockets` | 已部署至腾讯云 `/handrehab/`；**主力 LLM 已切换为 `LongCat-2.6-Flash-Preview`（非思考）+ `deepseek-flash` 故障回退** |

### 2.2 现有语音与智能体关键文件（改造前务必先读）
- **后端（`handrehab2027/backend/`）**：
  - `app/config.py`：运行时环境变量加载（`.env`）。
  - `app/main.py`：FastAPI 入口、`/health` 与现有 `/ws/device/{room_id}`、`/ws/viewer/{room_id}` WebSocket 路由。
  - `app/agent/llm_client.py`：`OpenAICompatLLMClient`，主备切换 `[LongCat-2.6-Flash-Preview, deepseek-flash]`，均强制关闭思考模式（`{"thinking": {"type": "disabled"}}`）。
  - `app/agent/retriever.py`：纯 Python 中文 unigram+bigram BM25 + 临床标签加权检索器，加载 `backend/knowledge/` 下 4 份 JSON（共约 **10.5 KB**，毫秒级响应，无需下载向量模型）：
    - `kb_assessment_scales.json`
    - `kb_training_protocols.json`
    - `kb_tcm_relaxation.json`
    - `kb_safety_guardrails.json`
  - `app/agent/coach_service.py`：对话式教练（RAG + 安全红线检测 + 处方/热敷卡挂载 + 语音模式短句限制 + 离线规则兜底）。
  - `app/agent/prescription_engine.py`：处方生成 + `PrescriptionSafetyGuard` 确定性安全护栏。
  - `app/agent/voice_service.py`：现有级联语音服务（百炼 REST `qwen-audio-3.1-asr-flash` + `qwen-audio-3.1-tts-flash` + LRU 缓存）。**须完整保留作为回退链路。**
  - `app/api/agent.py`：`/api/agent/chat`、`/chat/stream`、`/prescribe`、`/confirm`、`/asr`、`/tts`、`/threads`。
  - `app/db.py`：SQLite 持久层（`sessions`、`baselines`、`prescriptions`、`chat_threads`、`chat_messages`）。
  - `requirements.txt`：已包含 `websockets>=13.0,<16.0`、`httpx`、`openai`、`fastapi`。
- **Android 端（`handrehab2027/android-app/app/src/main/java/com/handrehab/twin/`）**：
  - `bridge/AudioRecorderController.kt`：现有 16kHz/16bit/Mono `AudioRecord` + 端侧 VAD（`HandsFreeVadGate`）+ 封装 WAV Base64。
  - `bridge/AndroidHostBridge.kt`：暴露 `window.AndroidHost` 给 WebView。
  - `bridge/VoiceCoach.kt`：Android 系统离线 TTS。
  - `ui/MainActivity.kt`：权限管理、生命周期、事件脚本注入（`emitWebScript`）。
  - `app/build.gradle.kts`：当前未引入 OkHttp（如需原生 WebSocket 建议新增 `okhttp` 依赖）。
- **前端（`handrehab2027/web-twin/src/`）**：
  - `pages/TwinTrainingPage.tsx`：P02 训练页（双分屏、轻量 `[AI]`/`[我]` 对话气泡、语音状态机、`liveCtxRef` 实时训练态势、半双工回声门控）。
  - `adapters/voiceBridge.ts`：统一语音桥（级联 ASR/TTS、流式切片播放、预制本地 MP3 `playCoachClip`）。
  - `adapters/androidBridge.ts`：Web ↔ Android 桥接类型与调用封装。
  - `training/voiceIntentRouter.ts`：端侧本地指令 0ms 拦截路由（重来 / 换手 / 暂停 / 疼痛急停）。
  - `training/realtimeCoach.ts`：端侧 30Hz 动作教练主动纠偏提示（触发预制 MP3）。

---

## 三、为什么改造 & 实时语音双链路目标

### 3.1 现有级联链路的瓶颈
当前 P02 为 **“级联三段式 + 半双工”**：
`AudioRecord 切句 WAV → POST /api/agent/asr → voiceIntentRouter / LongCat + RAG → POST /api/agent/tts → <audio> 播放`
- **优点**：成本极低、100% 经过 BM25 RAG + 安全护栏、UI 指令可控、稳定可靠。
- **不足**：首句延迟约 1.5~2.8s；AI 说话期间必须锁麦防回声（半双工），用户无法自然插嘴打断；转写后丢失语气/吃力/疼痛等声音副语言情绪。

### 3.2 新增实时语音主链路的收益与计费现实
团队目前拥有阿里云百炼 **`qwen-audio-3.1-realtime-flash`** 与 `qwen-audio-3.1-live` 各 **1M Token** 试用额度（有效期至次年 2 月）。
- **选型结论**：选用 **`qwen-audio-3.1-realtime-flash`**（不选按会话时长计费的托管外壳 `live`），直接消耗 Token 额度且完全自主可控。
- **官方计费特性（华北2 北京参考原价）**：
  - 文本输入 `1.5 元 / 1M` ｜ 音频输入 `6.0 元 / 1M` ｜ 音频输出 `12.0 元 / 1M`（音文同出时伴随文本不另收费）。
  - **关键陷阱（多轮平方累积）**：历史用户音频和系统 `instructions` 会在后续每一轮作为输入重复计费；模型输出音频仅计费一次。
  - 因此必须实施下文的 **“常驻极简 Prompt + 端侧静音门控 + 8 轮无感轮转”**，否则静音长流会在数小时内烧光 1M 额度。

### 3.3 双链路共存原则（主链路 + 零删除回退）
**绝不删除现有级联代码！** 最终架构如下：
- **主力推理大模型**：`LongCat-2.6-Flash-Preview`（非思考）+ `deepseek-flash` 故障回退——继续负责 **P05 智能助手文字问答、结构化处方生成、以及 P02 语音回退时的云端大脑**。
- **P02 主语音链路**：`qwen-audio-3.1-realtime-flash`（WebSocket 全双工，端到端音频输入/输出 + 随时打断 + `smart_turn_v2` 语义断句）。
- **P02 回退链路**：保留现有 `HandsFree` 级联链路（`AudioRecord WAV → /asr → voiceIntentRouter / LongCat → /tts 或系统 TTS`）。当 Realtime 未配置、断网、握手超时、或百炼返回 `429 / QuotaExceeded` 时 **2 秒内无感自动回退**。

---

## 四、实时语音改造初步方案（供 GPT 细化与实现）

### 4.1 整体数据流拓扑
```text
┌──────────────────────────────────────────────────────────┐
│                 Android App (原生 + WebView)              │
│  ┌──────────────────────────────┐  ┌──────────────────┐  │
│  │ RealtimeVoiceSession.kt (新) │  │ TwinTrainingPage │  │
│  │ · 16kHz PCM + VOICE_COMM     │  │ · 轻气泡字幕展示  │  │
│  │ · 硬件 AEC + NoiseSuppressor  │  │ · context_update │  │
│  │ · 端侧智能静音门控 + 预缓冲   │  │ · UI 指令执行     │  │
│  │ · 24kHz AudioTrack 流式播放   │  │ · 自动/手动回退   │  │
│  └──────────────┬───────────────┘  └────────▲─────────┘  │
└─────────────────┼───────────────────────────┼────────────┘
                  │ WSS /handrehab/ws/agent/realtime
                  ▼
┌──────────────────────────────────────────────────────────┐
│            Tencent 后端 FastAPI (127.0.0.1:8090)          │
│  app/agent/realtime_voice.py (新增)                       │
│  · 服务端注入 DASHSCOPE_API_KEY（不入 APK）                │
│  · 下发 session.update（Mini知识卡 + Tools + smart_turn_v2）│
│  · 拦截 Tool Call：就地调 retriever.py / db.py / 回传 UI 指令│
│  · 轮次计数：空闲满 8 轮静默压缩摘要并重建上游会话           │
└─────────────────┬────────────────────────────────────────┘
                  │ WSS wss://dashscope.aliyuncs.com/api-ws/v1/realtime
                  │     ?model=qwen-audio-3.1-realtime-flash
                  ▼
       阿里云百炼 qwen-audio-3.1-realtime-flash
       （若控制台使用专属 Workspace 域名，改为环境变量配置）
```

> **提示**：接入百炼时，建议同时支持环境变量 `DASHSCOPE_REALTIME_URL` 与可选 `DASHSCOPE_WORKSPACE_ID`，默认通用地址 `wss://dashscope.aliyuncs.com/api-ws/v1/realtime`。

### 4.2 混合输入设计：Mini 知识卡 + 动态态势 + Function Calling
核心目标：**常驻 Token 最小化，专业知识与数据按需实时拉取**。

1. **常驻 System `instructions`（精简至约 450 字 / ~400 Token）**
   - 角色与口语规范：「AI 绕指柔」居家手部康复陪伴教练；语气温暖鼓励，**每次回复 1~2 句（≤60 字）**，禁止使用编号列表、表格或 Markdown 符号。
   - **Mini 康复红线卡**（提炼自 `backend/knowledge/*.json` 4 份文档）：
     1. 疼痛/刺痛/麻木/抽筋/红肿或明显疲劳 → **立刻**劝停休息，并必须调用 `control_training(action="emergency_stop")`；
     2. 晨僵/僵硬 → 建议 38–40℃ 温水泡手或热敷 5–10 分钟，在无痛范围内慢动；
     3. 五指伸展 → 手腕放稳防代偿、慢握慢张、不憋气；
     4. 对指捏合 → 拇指指腹轻触目标指指腹、其余三指保持自然放松；
     5. 数据诚实红线 → 当前纯视觉模式无肌张力/IMU 数据，严禁编造；
     6. 居家辅助声明 → 持续不适建议及时咨询康复医师。
2. **动态态势静默同步（文本 + 语音混合输入）**
   - 前端仅在**关键状态变化**时（进入训练、换手、换模式、完成一组、薄弱指变更）发送轻量 JSON 事件：
     `{"type": "context_update", "hand": "right", "mode": "extension", "reps": "2/3", "weakestFinger": "拇指", "angleDeg": 25}`
   - 后端将最新态势摘要拼入 `session.update` 的 `instructions` 末尾，**不触发 `response.create`**（零额外音频输出费）。
3. **3 个 Function Calling 工具**
   - `search_rehab_knowledge(query, category?)`：**后端就地调用** `app/agent/retriever.py`（BM25，耗时 <5ms），返回 Top-2 `snippet + guidance` 供模型转述（用于穴位按摩、评估指标含义、居家护理细节）。
   - `get_user_rehab_profile(handedness?)`：**后端就地查 SQLite**（`db.get_latest_baseline` / `db.list_sessions` / `db.get_latest_prescription`），返回基线 ROM、近 3 次评分趋势及当前处方摘要。
   - `control_training(action, target?)`：**后端下发 `ui_command` 事件至客户端**，支持 `restart`、`switch_hand`、`switch_mode`、`emergency_stop`、`pause_companion`，并立即回填 `function_call_output` 让 AI 口头确认。

### 4.3 Android 原生全双工音频设计（避开 WebView 瓶颈）
**切勿**将每秒 20 帧的 Base64 PCM 通过 WebView JS 桥来回传递（会卡死 3D 双手 60fps 渲染且无法做硬件回声消除）。

建议在 `android-app` 新增 `bridge/RealtimeVoiceSession.kt`（引入轻量 `okhttp` WebSocket 依赖）：
1. **上行采集**：`AudioRecord` 使用 `16000 Hz / 16bit / MONO`、`AudioSource.VOICE_COMMUNICATION`；尝试挂载系统硬件 **`AcousticEchoCanceler` (AEC)** 与 **`NoiseSuppressor` (NS)**（需判断 `isAvailable()` 并安全降级）。
2. **下行播放**：`AudioTrack` 使用 `24000 Hz / 16bit / MONO`、`USAGE_VOICE_COMMUNICATION`、`MODE_STREAM` 边收边播。
3. **真·全双工打断**：监听服务端转发的 `input_audio_buffer.speech_started` 事件，立即调用 `audioTrack.pause(); audioTrack.flush(); audioTrack.play()` 并清空待播缓冲，实现毫秒级插嘴打断。
4. **轻量 JS 桥通信**：仅通过现有 `window.__HANDREHAB_BRIDGE__` 向 WebView 推送控制与字幕事件（`phase`、`user_transcript`、`ai_text_delta`、`ui_command`、`fallback_to_cascade`），WebView 零音频压力。

### 4.4 保护 1M 额度的三道成本护栏
1. **端侧智能静音门控（默认开启）**：静音持续 `> 1.5s` 时暂停发送 `input_audio_buffer.append`；本地环形缓存最近 `300ms` PCM，一旦检测到人声立即先补发预缓冲再续传实时帧——兼顾 `smart_turn_v2` 语义断句与砍掉 80%+ 空麦静音 Token 消耗。
2. **8 轮无感上下文轮转**：后端维护当前会话轮次计数器；每满 **8 轮** 且模型处于空闲态时，把最近几轮文字转写压缩为简短摘要（≤120 字）放入新 `instructions`，静默重建上游 WS 会话，清零累积的历史音频 Token。
3. **高频提示音继续走本地 MP3**：开场白、动作节拍纠偏继续复用 `playCoachClip()` 播放 App 内置 0ms MP3，不触发任何云端会话消耗。

### 4.5 后端配置与双链路自动回退契约
- **`backend/.env` 新增建议项**：
  ```env
  VOICE_COMPANION_MODE=realtime   # realtime | cascade | auto
  VOICE_REALTIME_MODEL=qwen-audio-3.1-realtime-flash
  VOICE_REALTIME_VOICE=longanqian_v3.1
  DASHSCOPE_REALTIME_URL=wss://dashscope.aliyuncs.com/api-ws/v1/realtime
  DASHSCOPE_WORKSPACE_ID=
  ```
- **`GET /health` 建议新增字段**：`voiceRealtimeConfigured: bool`、`voiceCompanionMode: str`。
- **回退策略（`TwinTrainingPage.tsx`）**：
  - 优先启动 `RealtimeVoiceSession`；
  - 若 `/health` 显示 `voiceRealtimeConfigured=false`、WS 握手 >4s 超时、上游返回鉴权失败/配额耗尽（`429` / `QuotaExceeded`）、或单次训练内异常断连达 2 次 → **自动静默切回现有 `HandsFree` 级联链路**；
  - 在 P02 信息抽屉增加手动开关 **「语音引擎：实时全双工 / 级联回退」**，方便开发与答辩对比。

---

## 五、推荐分阶段实施步骤与验收标准

### 阶段 A：后端 WebSocket 代理与 Function Calling 联调
- **改动文件**：`backend/app/config.py`、`backend/app/models/schemas.py`、`backend/app/main.py`、`backend/app/agent/realtime_voice.py`（新增）、`backend/tests/test_realtime_voice.py`（新增）。
- **Nginx 检查**：在 `tencent` 确认 `location ^~ /handrehab/` 的 WebSocket Upgrade 头（`Upgrade` / `Connection`）与 `proxy_read_timeout`（建议 `>= 300s`）正确生效。
- **验收**：用 Python WS 客户端连 `/handrehab/ws/agent/realtime`，实测完成：① 语音/文本问诊流式回传 24kHz PCM；② 触发 `search_rehab_knowledge` 返回真实知识库引用；③ 说“我手有点抽筋了”触发 `control_training(emergency_stop)`；④ 满 8 轮自动轮转日志正常；⑤ `pytest` 全通过且匿名审查 0 违规。

### 阶段 B：Android 原生流式全双工与硬件 AEC
- **改动文件**：`android-app/gradle/libs.versions.toml`、`android-app/app/build.gradle.kts`、`bridge/RealtimeVoiceSession.kt`（新增）、`bridge/AndroidHostBridge.kt`、`bridge/VoiceEvents.kt`（或现有事件注入模块）、`ui/MainActivity.kt`。
- **验收**：`gradlew.bat testDebugUnitTest assembleDebug --no-daemon` 通过；真机（小米 HyperOS）验证免提播放期间无自激回声、开口可毫秒级打断 AI、退到后台立即释放麦克风与 WS。

### 阶段 C：前端双链路集成、自动回退与真机体验验收
- **改动文件**：`web-twin/src/adapters/androidBridge.ts`、`web-twin/src/pages/TwinTrainingPage.tsx`（及必要的少量 CSS）。
- **验收**：
  - `web-twin`：`npm run lint`、`npm test`、`npm run build` 全通过并执行 `scripts/sync_web_to_android.ps1`；
  - 正常态 P02 显示轻气泡流式字幕、响应 <1s、支持随时打断与语音控 UI；
  - 模拟断网 / 密钥失效 / 手动切换时，2 秒内平滑回退到现有级联链路（LongCat + 原语音或系统 TTS）；
  - 全仓运行 `python handrehab2027/backend/scripts/audit_anonymity.py` 确认 **0 违规**。

---

## 六、本轮 `LongCat-2.6-Flash-Preview` 接入变更记录
- `backend/app/config.py`：默认 `llm_model` 从 `LongCat-2.5` 更新为 `LongCat-2.6-Flash-Preview`。
- `backend/app/agent/llm_client.py`：`_build_extra_body()` 中增加 `"longcat"` 分支，在 `LLM_ENABLE_THINKING=false` 时显式下发 `{"thinking": {"type": "disabled"}}`；保留 `deepseek-flash` 作为故障回退。
- `backend/.env.example`：主模型模板更新为 `LLM_PROVIDER=longcat`、`LLM_BASE_URL=https://api.longcat.chat/openai/v1`、`LLM_MODEL=LongCat-2.6-Flash-Preview`。
- `backend/tests/test_llm_fallback.py`：新增 `LongCat-2.6-Flash-Preview` 非思考参数、围栏 JSON 提取及故障回退至 `deepseek-flash` 的单元测试。
