# M4 阶段交接文档：云端智能体、适老化 AI 康复管家与下一步语音/实时陪伴计划

> 更新日期：2026-12-06  
> 适用分支：`main`（当前已推送最新提交：`592326d`）  
> 适用目录：`handrehab2027/`（严禁修改同级遗留目录 `docs/`、`swcontest_docs/`、`HandRehab_version2026/`）

---

## 一、项目红线与必须持续遵守的约束

1. **严格匿名**：所有代码、注释、文档、示例数据、UI 文案中**严禁出现**高校、学院、导师或成员真实姓名（统一使用 `com.handrehab.twin`、`HandRehab2027`、`AI 绕指柔`、`团队`、`开发者`）。
2. **数据诚实**：纯视觉模式（`vision_rear` / `vision_front`）必须保持 `HandStateFrame.tension5 = null`、`imu = null`；临床量表映射（Brunnstrom / FMA-UE）必须明确标注为非医疗诊断的运动学启发式参考。
3. **密钥零硬编码**：所有 LLM 与语音 API Key 仅放在 git 忽略的 `handrehab2027/backend/.env` 中，绝不提交 `.env`、`*.db`、`local.properties`、`*.jks`。提交前必须运行 `backend/scripts/audit_anonymity.py`（当前 0 违规）。
4. **移动端优先与机型兼容**：当前调试机型为小米（HyperOS），**比赛交付机型为 OPPO（ColorOS）**，所有语音与权限方案均需避免厂商绑定接口，确保小米调试通过即 OPPO 零适配。

---

## 二、当前已完成的工作（已测试、真机验收并推送 `origin/main`）

### 1. 云端康复智能体与独立后端（`handrehab2027/backend/`，提交 `299d6e6` & `f33990a`）
- **结构化中文康复知识库（16 篇）**：`backend/knowledge/`
  - `kb_assessment_scales.json`（ASSH TAM、Brunnstrom 边界、FMA-UE 参考、LDLJ 流畅度）
  - `kb_training_protocols.json`（五指伸展、拇指对指、果园丰收、弱指唤醒、拇指对掌）
  - `kb_tcm_relaxation.json`（38–40℃ 晨僵温水热敷、合谷/劳宫/八风穴放松、日常养护）
  - `kb_safety_guardrails.json`（疼痛/麻木/痉挛立即停练、疲劳度 ≥ 4 强制降档、抗代偿与双侧分练、非诊断声明）
- **轻量中文 RAG 检索**：`backend/app/agent/retriever.py`（纯 Python 中文 unigram+bigram BM25 + 临床标签加权，无外部向量模型下载）。
- **OpenAI 兼容大模型客户端**：`backend/app/agent/llm_client.py` & `app/config.py`
  - 通过 `backend/.env` 一键切换 `LongCat-2.5`（前期调试，已真机联调通过）与 `DeepSeek`（稳定部署）；
  - 已针对 `LongCat-2.5` 思考模型特点适配 `max_tokens=2048/2400`、`min_timeout=30~35s` 及超时不重复重试；
  - 密钥缺失、离线或超时时自动降级为确定性规则引擎。
- **RAG 处方引擎 + 确定性安全护栏**：`backend/app/agent/prescription_engine.py`
  - `PrescriptionSafetyGuard` 强制限幅 `targetFlexionDeg ∈ [20°, 90°]`、`holdMs ∈ [500, 3000]`、`difficulty ∈ [1, 3]`；
  - 当 `fatigue >= 4` 或提及疼痛/刺痛/麻木/抽筋/痉挛/红肿时，强制降档为 `difficulty = 1`、`targetFlexionDeg ≤ 50°`、`durationSec ≤ 600`；
  - 自动剥离大模型可能编造的假 `docId`，仅保留真实知识库引用。
- **对话式康复教练与三层上下文记忆**：`backend/app/agent/coach_service.py`、`app/api/agent.py`、`app/db.py`
  - 接入 10 条短期窗口 + 超长对话滚动摘要（`rollingSummary`）+ 近期评估分数趋势与正在执行的采纳方案（`activePlanSummary`）；
  - SQLite 自动幂等建表与迁移：`sessions`（含左右手）、`session_frames`、`baselines`（左右手独立）、`prescriptions`、`chat_threads`、`chat_messages`；
  - 已开放 REST 接口：
    - `GET /health`（含 `Access-Control-Allow-Private-Network: true` 适配 Android WebView）
    - `POST /api/sessions/sync`（幂等批量同步 + Python/NumPy 五维重算 `app/evaluator/five_dim.py` + 自动更新基线）、`GET /api/sessions?handedness=left|right`、`DELETE /api/sessions/{id}`
    - `GET/POST /api/baseline`
    - `GET /api/agent/status`、`POST /api/agent/prescribe`、`POST /api/agent/confirm`、`GET /api/agent/prescription/latest`
    - `POST /api/agent/chat`、`GET /api/agent/threads`、`GET /api/agent/threads/{id}`、`DELETE /api/agent/threads/{id}`
- **容器化与工程脚本**：`backend/Dockerfile`、`backend/scripts/audit_anonymity.py`、`backend/scripts/benchmark_ws.py`。
- **后端验证**：`pytest` **25 / 25 全部通过**，`LongCat-2.5` 真实调用已验证通过。

### 2. 适老化 AI 康复管家（P05a）与图形化方案详情页（P05b）（提交 `f33990a` & `592326d`）
- **P05a AI 康复管家（`web-twin/src/pages/AssistantPage.tsx`、`components/AssistantWidgets.tsx`、`storage/chatStore.ts`）**：
  - 顶栏左上方 **小机器人图标统一作为左侧滑会话侧边栏入口**：支持开启新对话（强制复用已有同手别空会话，防重复创建）、跨左右手切换历史会话、二次确认单删/清空、直达云端连接设置；
  - **上部居中大尺寸左/右手交互式解剖模型**（`InteractiveHandModel`）：五指按红/黄/绿着标全称与角度，右手自动水平镜像且文字保持正向，轻点任意手指直接发起专属提问；
  - **下方靠左三栏黑色大字快捷卡片**（「感觉累 / 酸痛」「调整训练难度」「大白话看报告」），去掉灰色小字副标题；
  - **完整 GFM Markdown 渲染器**：集成 `react-markdown` + `remark-gfm`，支持可横向滑动的表格、标题、列表、引用与代码块；
  - **内嵌行动卡片与语音交互底座**：方案卡支持「一键采纳」并回传云端；晨僵热敷指南卡内嵌可交互「10 分钟温水热敷倒计时器」；每条 AI 回复支持「🔊 朗读 / 停止」；底部默认「语音优先」大按钮 + 「常问」口语面板 + 键盘切换；
  - **本地持久化与端云协同**（`web-twin/src/adapters/backendClient.ts`、`storage/chatStore.ts`）：支持 `http://127.0.0.1:8000`（USB `adb reverse` 免 WiFi 直连）与局域网 IP，断网无缝退回端侧规则引擎。
- **P05b 个性化方案详情页（`web-twin/src/pages/PlanDetailPage.tsx`、`components/RehabMotionDemo.tsx`）**：
  - 修复弱指渐进目标角算法（按最弱指真实活动度渐进加 `8°/12°/16°`，不再因整手总分高给 19° 弱指硬塞 68°）；
  - 顶部精简蓝卡：左/右手高亮小图 + `当前 → 目标` 渐进进度条 + 右上角 `✨ 云端定制`；
  - 中部 **「今日训练清单」3 组精细 60fps 有机矢量循环动图**（外轮廓联合描边 + 无缝渐变填充 + 关节微折痕 + 掌心投影）：
    1. 五指舒缓伸展（生物力学级联卷握与扇形展开）
    2. 抓取苹果游戏（手掌中心与苹果坐标数学对齐、手掌→苹果→前层抓握手指分层渲染）
    3. 拇指对指练习（拇指与目标指柔弧对触成“O”形 + 翠绿涟漪，其余三指保持伸直）
    - 点任意卡片弹出 `188×188` 大号慢放示范弹窗，支持一键直达对应训练；
  - 保留 **竖排四周阶段目标** 并动态融入当前左/右手与弱指。
- **Android 宿主配合升级**：
  - `VoiceCoach.kt` & `AndroidHostBridge.kt`：新增 `stopSpeak()` 并切换为 `QUEUE_FLUSH`；
  - `TwinWebViewFactory.kt` & `AndroidManifest.xml`：放行本地/局域网 HTTP 混合内容请求，确保打包 WebView 可通过 USB `adb reverse` 或局域网连接后端。
- **前端验证**：`vitest` **54 / 54 通过**，`tsc --noEmit && vite build` 通过，已同步至 `android-app/app/src/main/assets/web-twin` 并安装真机验收。

---

## 三、本地联调环境速查（接手即用）

1. **后端虚拟环境**：`handrehab2027/backend/.venv`（Python 3.14.9，已安装 FastAPI、uvicorn、openai、numpy、pytest、httpx 等）。
2. **启动电脑后端**：
   ```powershell
   & "D:\VS_CODE\HandRehab\software\handrehab2027\backend\.venv\Scripts\uvicorn.exe" app.main:app --app-dir "D:\VS_CODE\HandRehab\software\handrehab2027\backend" --host 0.0.0.0 --port 8000
   ```
3. **手机免 WiFi USB 直连后端**：
   ```powershell
   adb reverse tcp:8000 tcp:8000
   ```
   （手机 App 内默认服务器地址即为 `http://127.0.0.1:8000`；同一 WiFi 时在 AI 管家顶栏状态胶囊里改成电脑局域网 IP 即可。）
4. **Android 编译环境**：JDK 21（`C:\Program Files\Java\jdk-21.0.10`），需设置 `$env:JAVA_TOOL_OPTIONS = "-Djdk.tls.client.enableMlkem=false"` 并加 `--no-daemon`。

---

## 四、下一步开发计划（按优先级排序）

### Phase 1：全品牌安卓统一语音底座（阿里云百炼 DashScope 官方接口，已拍板方案 2）

**背景与目标**：调试机为小米，比赛机为 OPPO；避免厂商割裂的 `SpeechRecognizer`，统一采用 **Android 原生 `AudioRecord`（16kHz 单声道 WAV）+ 后端转发阿里云百炼官方 ASR/TTS**，并完善离线系统 TTS 对 OPPO ColorOS 的兼容。

#### 1.1 接入前需由用户提供的确认信息（1 分钟）
- 在 `backend/.env` 中填入阿里云百炼 `DASHSCOPE_API_KEY`（及确认所选具体模型名，已在截图选定）：
  - ASR：`qwen-audio-3.1-asr-flash`（短语音识别）
  - TTS：`qwen-audio-3.1-tts-next`（自然拟人中文播报）
- 若该最新型号在百炼控制台有新版接口文档（REST URL / 请求体 JSON / 音色参数名 `voice`），接手开发时直接对照阿里云百炼控制台的 API 示例核对一遍即可一次联调通过。

#### 1.2 后端新增语音接口（`handrehab2027/backend/`）
- `backend/app/config.py` & `.env.example`：新增 `DASHSCOPE_API_KEY`、`VOICE_ASR_MODEL=qwen-audio-3.1-asr-flash`、`VOICE_TTS_MODEL=qwen-audio-3.1-tts-next`、`VOICE_TTS_VOICE`（默认温暖女声）、`VOICE_TIMEOUT_SEC=20`。
- `backend/app/agent/voice_service.py`（新建）：
  - `transcribe_wav(audio_bytes: bytes) -> str | None`：封装百炼官方 ASR 接口，将 16kHz WAV（或 base64）转为带标点中文文本；
  - `synthesize_speech(text: str) -> tuple[bytes, str] | None`：调用百炼官方 TTS 接口返回音频字节与 `content_type`（`audio/mpeg` 或 `audio/wav`），自动截断/清理 Markdown 符号；
  - 任何 Key 缺失、超时或网络异常均返回 `None`，前端自动无缝退回离线方案。
- `backend/app/api/agent.py`：
  - 新增 `POST /api/agent/asr`（接收 `multipart/form-data` WAV 或 JSON base64 音频，返回 `{ "text": "...", "model": "..." }`）；
  - 新增 `POST /api/agent/tts`（接收 `{ "text": "...", "voice": "..." }`，直接返回音频二进制流或 503 触发前端系统 TTS 兜底）；
  - 扩展 `POST /api/agent/chat` 支持 `voiceMode: bool = False`（P02 语音互动时输出 50~90 字口语短答，便于直接朗读）。
- 新增后端单元测试 `backend/tests/test_voice_api.py`（Mock DashScope HTTP 响应测试正常与降级路径）。

#### 1.3 Android 原生语音桥与 OPPO 适配（`handrehab2027/android-app/`）
- `AndroidManifest.xml`：
  - 新增 `<uses-permission android:name="android.permission.RECORD_AUDIO" />`；
  - **关键 OPPO/Android 11+ 兼容补丁**：新增 `<queries>` 声明 `android.intent.action.TTS_SERVICE`，防止 OPPO ColorOS 找不到离线中文 TTS 引擎。
- `bridge/VoiceCoach.kt`：
  - 增加 `UtteranceProgressListener`，将播报开始/结束事件（`onStart` / `onDone` / `onError`）回调至 WebView（用于自动复位朗读按钮状态，以及 Phase 2 半双工防回声）；
  - 语速微调为 `0.94f` 更适合中老年听清。
- `bridge/AudioRecorderController.kt`（新建）：
  - 基于 Android 标准 `AudioRecord` 录制 16kHz / 16bit / 单声道 PCM，自动封装标准 44 字节 WAV 头；
  - 实时计算音量 RMS（回调给 WebView 驱动麦克风声波动画），支持最大时长保护（如 30 秒）与静音自动检测（可选）；
  - 停止录音后将 WAV 以 Base64（或本地临时读取）通过 `window.__HANDREHAB_BRIDGE__.onAudioRecorded(base64Wav)` 回调给前端上传 `/api/agent/asr`。
- `bridge/AndroidHostBridge.kt` & `ui/MainActivity.kt`：
  - 暴露 `startAudioRecord()`、`stopAudioRecord()`、`cancelAudioRecord()`，并统一接入 `RECORD_AUDIO` 运行时权限申请。

#### 1.4 前端语音服务升级（`web-twin/src/adapters/voiceBridge.ts` & `backendClient.ts`）
- **录音转文字链路**：优先走 `AndroidHost.startAudioRecord()` → `POST /api/agent/asr`（百炼 `qwen-audio-3.1-asr-flash`）→ 若无网/后端未连，降级浏览器 `SpeechRecognition` / 适老化「常问」快捷短语面板；
- **拟人朗读链路**：联网时优先 `POST /api/agent/tts`（百炼 `qwen-audio-3.1-tts-next`）用 HTML5 `<audio>` 播放，**离线或失败秒切 Android 原生 `VoiceCoach.speak()`**，确保全品牌手机任何网络状态下都能出声。

---

### Phase 2：P02 数字孪生页面实时 AI 语音陪伴与双向交互

1. **端侧 30Hz 实时动作教练引擎（`web-twin/src/training/realtimeCoach.ts`，零延迟、离线可用）**：
   - 监听 `useTwinTraining` 实时 15-DOF 角度、腕部偏移、顺滑度与错手状态；
   - **节拍口令**：“慢慢握紧……保持一秒……好，完全张开！第 1 次完成！”
   - **针对性纠偏（带 6~8 秒防刷屏冷却）**：红/黄弱指幅度不足提醒、手腕晃动抗代偿提醒、速度过快提醒、伸错左/右手提醒、离开画面提醒；
   - 播报前优先走轻量短句缓存/原生 TTS（保证 < 150ms 零延迟不卡节奏）。
2. **P02 深色舞台轻量化语音交互 UI（`TwinTrainingPage.tsx` & `twin-page.css`）**：
   - 顶栏增加「🔊 语音陪伴开关」（一键静音）；
   - 3D 手模下方增加轻量半透明 **AI 教练字幕气泡**（同步显示播报短句）；
   - 底部/右侧边缘增加 **「🎙️ AI 语音私教」悬浮声波圆球**：默认点一下说话（半双工：录音时自动静音 TTS，播报时暂停收音，杜绝回声自触发）；可选设置「播完自动听 5 秒」免提模式。
3. **双层语音指令路由**：
   - **端侧瞬时指令（< 200ms，ASR 返回或本地关键词命中立即执行）**：`暂停/休息`、`继续/开始`、`重来`、`太累了/有点痛/抽筋`（立即安全暂停并触发轻柔保护）、`慢一点/简单点`、`换左手/换右手`、`静音`；
   - **云端实时问答**：其余开放式康复提问带上当前 **实时五指角度、最弱指与流畅度快照** 发给 `POST /api/agent/chat`（`voiceMode: true`），拿到 60~90 字口语化回答后立刻语音播报。
   - *(进阶可选)*：若后续需要“打电话级”可打断全双工语音对话，可基于 `qwen-audio-3.1-realtime-plus` 单独扩展 WebSocket 实时通话通道。

---

### Phase 3：全链路同步完善与 OPPO 比赛机验收

1. **P04 结算页 & P06 档案页自动静默同步**：保存训练报告后若后端可达，后台自动调用 `POST /api/sessions/sync` 将 `syncStatus` 更新为 `synced`。
2. **OPPO 真机全流程验收**：在比赛 OPPO 机型上实测相机帧率、手部追踪、麦克风录音授权、百炼 ASR/TTS 延迟、断网离线系统 TTS 兜底及 USB/局域网切换。
3. **交付前终审**：运行 `backend/tests`、`web-twin` `vitest`、`audit_anonymity.py`（0 违规）与 `benchmark_ws.py`，核对所有敏感文件未被提交。
