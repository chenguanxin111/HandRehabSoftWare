# Milestone 5 执行计划：云服务器 IP 绑定、全品牌语音底座与 P02 实时 AI 语音陪伴

- **前置阅读**：[README.md](../README.md)、[01-architecture-and-protocol.md](../01-architecture-and-protocol.md)、[M4 交接与语音规划](../report/M4-handoff-cloud-agent-and-voice-plan.md)、[服务器部署指南](../report/M4-server-deployment-guide.md)
- **目标**：在已部署上线的独立云端后端（Nginx 反向代理入口 `http://134.175.40.66/handrehab`，内部绑定 `127.0.0.1:8090`）基础上，完成：
  1. **前端默认直连云服务器 IP**（保留手动覆盖与离线降级能力）；
  2. **全品牌安卓统一语音底座**（Android 原生 `AudioRecord` + 后端转发阿里云百炼官方 ASR/TTS + OPPO ColorOS / 小米 HyperOS 离线系统 TTS 兜底）；
  3. **P02 数字孪生实时 AI 语音陪伴与双向交互**（端侧 30Hz 零延迟节拍与纠偏教练 + 半双工悬浮语音私教 + 双层指令路由）；
  4. **P04/P06 静默上云同步、服务器热更新与 OPPO 真机验收**。

---

## 0. 已部署云端服务基线（严禁破坏同机既有服务）

- **云服务器公网入口（Nginx 反向代理，无需额外开放安全组端口）**：
  - REST Base URL：`http://134.175.40.66/handrehab`（可选 HTTPS：`https://134.175.40.66:8443/handrehab`）
  - WebSocket Viewer URL：`ws://134.175.40.66/handrehab/ws/viewer/{roomId}`（可选 WSS：`wss://134.175.40.66:8443/handrehab/ws/viewer/{roomId}`）
- **服务器隔离工作区**：`/opt/handrehab/repo/backend`（配套契约目录 `/opt/handrehab/repo/protocol`）
- **独立 `systemd` 服务**：`handrehab-backend.service`（单进程 `--workers 1`，仅监听本机 `127.0.0.1:8090`，由 Nginx `location ^~ /handrehab/` 转发并剥离前缀）
- **同机既有服务隔离红线**：服务器 `8000`、`80`、`443`、`8443`、`3000`、`5432` 等端口运行有其他既有 API 服务。后续任何部署、更新、重启操作**严禁触碰** `/opt/wgtx*`、Nginx 其他既有路由、其他 `systemd` 单元或非 `8090` 端口。
- **公网实测验证通过**：外部直连 `http://134.175.40.66/handrehab/health` 与 `https://134.175.40.66:8443/handrehab/health` 均已返回 HTTP 200（`LongCat-2.5` + 16 篇知识库 RAG 就绪），原有站点路由完全不受影响。

---

## Phase A：前端默认写死云服务器 IP（保留手动覆盖入口）

修改 `web-twin/` 默认后端地址，使手机 App 安装后在 4G/5G 或任意 WiFi 下开箱即连云端智能体，无需每次手动改地址：

1. **`web-twin/src/adapters/backendClient.ts`**：
   - 将 `DEFAULT_SERVER_URL` 修改为 `"http://134.175.40.66/handrehab"`（`normalizeServerUrl` 会去掉末尾斜杠，拼接 `/health`、`/api/agent/chat` 后精确命中 Nginx `location ^~ /handrehab/`）。
   - **兼容旧缓存迁移**：若 `localStorage` 中保存的旧值为 `"http://127.0.0.1:8000"` 或 `"http://134.175.40.66:8090"`，在无显式自定义覆盖标识时自动升级为 `DEFAULT_SERVER_URL`，防止老安装覆盖后仍连向本地或旧端口。
2. **`web-twin/src/adapters/frameSource.ts`**：
   - 将默认 WebSocket Viewer URL 从 `ws://127.0.0.1:8000/ws/viewer/${roomId}` 更新为基于 `loadServerUrl()` 自动推导的 WebSocket 地址（如 `http://134.175.40.66/handrehab` -> `ws://134.175.40.66/handrehab/ws/viewer/${roomId}`，若为 `https://` 则推导 `wss://`）。
3. **`web-twin/src/pages/AssistantPage.tsx`**：
   - 更新服务器设置弹窗中的 `placeholder`、说明提示与默认快捷按钮为 **`默认云服务器 (134.175.40.66/handrehab)`**；保留“USB 本地调试 (`127.0.0.1:8000`)”与自定义输入作为备用。
4. **保持既有降级逻辑**：云端不可达或超时时，仍秒级退回端侧离线规则，绝不阻塞首页、训练与本地结算。

---

## Phase B：全品牌安卓统一语音底座（阿里云百炼 DashScope + 系统 TTS 兜底）

**设计原则**：调试机为小米（HyperOS），比赛交付机为 OPPO（ColorOS）。避开各厂商割裂的原生 `SpeechRecognizer`，采用 **Android 标准 `AudioRecord`（16kHz 单声道 WAV）+ 后端转发阿里云百炼官方 ASR/TTS**，同时补齐 OPPO 离线系统 TTS 兼容补丁。

### B.1 后端语音服务与路由（`handrehab2027/backend/`）
1. **`app/config.py` & `.env.example`**：
   - 新增环境变量（密钥严禁硬编码或提交）：
     - `DASHSCOPE_API_KEY=`
     - `VOICE_ASR_MODEL=qwen-audio-3.1-asr-flash`
     - `VOICE_TTS_MODEL=qwen-audio-3.1-tts-next`
     - `VOICE_TTS_VOICE=Chelsie`（或以百炼控制台该模型支持的温暖女声音色为准）
     - `VOICE_TIMEOUT_SEC=20`
   - *实现前核对要求*：对照阿里云百炼控制台对应型号最新 REST 文档，确认请求端点 URL、请求体 JSON 格式与返回音频编码字段。
2. **新建 `app/agent/voice_service.py`**：
   - `transcribe_wav(audio_bytes: bytes) -> tuple[str | None, str | None]`：调用百炼官方 ASR 将 16kHz WAV 转为带标点中文文本；
   - `synthesize_speech(text: str, voice: str | None = None) -> tuple[bytes, str] | None`：清理 Markdown 标记（`**`、`` ` ``、标题符号、链接语法）后调用百炼官方 TTS 返回音频字节与 `content_type`；
   - 任何 Key 缺失、超时或 HTTP 异常均安全返回 `None`，绝不抛未捕获异常阻塞请求。
3. **扩展 `app/api/agent.py`**：
   - `POST /api/agent/asr`：支持 `multipart/form-data`（WAV 文件）或 JSON（`audioBase64`），返回 `{ "text": "...", "model": "...", "fallback": false }`（降级时返回清晰错误码供前端切离线方案）。
   - `POST /api/agent/tts`：接收 `{ "text": "...", "voice": "..." }`，成功返回音频流（`audio/mpeg` 或 `audio/wav`），Key 缺失或失败返回 `503` 触发端侧系统 TTS 兜底。
   - 扩展 `POST /api/agent/chat`：新增可选参数 `voiceMode: bool = False`，开启时约束大模型输出 **50~90 字口语化短答**（无表格/冗长列表），适合训练中直接语音播报。
4. **单元测试 `tests/test_voice_api.py`**：Mock 百炼 HTTP 接口覆盖正常转写、Markdown 清洗播报、无 Key 返回 503 降级、`voiceMode=true` 短答约束等用例。

### B.2 Android 原生录音桥与 OPPO 兼容（`handrehab2027/android-app/`）
1. **`AndroidManifest.xml`**：
   - 新增 `<uses-permission android:name="android.permission.RECORD_AUDIO" />`。
   - **OPPO ColorOS / Android 11+ 必加**：在 `<queries>` 中声明 `<intent><action android:name="android.intent.action.TTS_SERVICE" /></intent>`，解决部分机型找不到离线中文 TTS 引擎问题。
2. **新建 `bridge/AudioRecorderController.kt`**：
   - 使用标准 `AudioRecord`（`SAMPLE_RATE = 16000`、`CHANNEL_IN_MONO`、`ENCODING_PCM_16BIT`）录制音频并封装标准 44 字节 RIFF WAV 头；
   - 录采期间节流计算音量 RMS（`0.0~1.0`）通过 `window.__HANDREHAB_BRIDGE__.onAudioRms(rms)` 推动前端声波动画；
   - 支持最长录音保护（30 秒自动停录防内存膨胀），停止时通过 `window.__HANDREHAB_BRIDGE__.onAudioRecorded(base64Wav)` 回传 WAV；取消时立即丢弃并释放 `AudioRecord`。
3. **升级 `bridge/VoiceCoach.kt`**：
   - 接入 `UtteranceProgressListener`，将播报状态（`onStart` / `onDone` / `onError`）通过 `window.__HANDREHAB_BRIDGE__.onTtsState(state)` 回调前端，用于自动复位朗读图标及半双工防回声；
   - 保持 `QUEUE_FLUSH` 与适合中老年听清的语速（`0.94f`）。
4. **`bridge/AndroidHostBridge.kt` & `ui/MainActivity.kt`**：
   - 暴露 `startAudioRecord()`、`stopAudioRecord()`、`cancelAudioRecord()`；
   - 首次调用录音时优雅触发系统 `RECORD_AUDIO` 运行时权限申请，拒绝权限时回调友好提示而非崩溃。

### B.3 前端语音适配器（`web-twin/src/adapters/voiceBridge.ts` & `backendClient.ts`）
- **ASR 链路**：优先调 `AndroidHost.startAudioRecord()` -> 收到 WAV 后上传 `POST /api/agent/asr`；若离线或无原生宿主，降级浏览器 `SpeechRecognition` 或提示使用适老化「常问」快捷面板。
- **TTS 链路**：联网且后端可用时优先调用 `POST /api/agent/tts` 并用 `<audio>` 播放；**失败、超时或离线时秒级无缝切换 `AndroidHost.speak(text)`**；全程向外部暴露统一的 `speak / stopSpeak / isSpeaking` 状态。

---

## Phase C：P02 数字孪生实时 AI 语音陪伴与双向交互

1. **端侧 30Hz 零延迟动作教练引擎（`web-twin/src/training/realtimeCoach.ts`）**：
   - 纯端侧实时运算，不依赖网络：
     - **节拍引导**：如 `“慢慢握紧……保持一秒……好，完全张开！第 1 次完成！”`
     - **针对性纠偏（6~8 秒防刷屏冷却）**：红/黄弱指弯曲/伸展幅度不足提醒、腕部晃动抗代偿提醒、动作过快提醒、伸错左右手提醒、手部离开镜头提醒。
   - **低延迟优先**：训练节拍与短纠偏优先走端侧本地缓存/原生 TTS（`< 150ms`），避免云端往返延迟打断动作节拍。
2. **P02 深色舞台轻量化语音交互 UI（`TwinTrainingPage.tsx` & `twin-page.css`）**：
   - **严格遵守 UI 清爽美学红线**（不堆砌小字、不遮挡 3D 手模）：
     - 顶栏增加「🔊 语音陪伴」一键开关（可随时静音）；
     - 3D 手模下方增加轻量半透明**单行 AI 教练字幕气泡**（最多两行，随播报淡入淡出）；
     - 底部/右侧边缘增加 **「🎙️ AI 语音私教」悬浮声波圆球**，点击即可说话。
   - **严格半双工防回声**：点击说话开始录音时自动 `stopSpeak()` 打断当前播报；AI 语音播报期间自动暂停收音（不自激误识别）；可选开关“播完自动倾听 5 秒”免提模式。
3. **双层语音指令路由**：
   - **第 1 层 — 端侧瞬时指令（`< 200ms`，ASR 返回文本或本地关键词命中立即执行）**：
     - `暂停 / 休息`、`继续 / 开始`、`重来`、`换左手 / 换右手`、`静音 / 闭嘴`、`慢一点 / 简单点`；
     - **安全保护指令**（`太累了 / 有点痛 / 疼 / 麻 / 抽筋`）：立即暂停当前训练并弹出柔和休息提示。
   - **第 2 层 — 云端实时问答**：其余开放式提问，自动采集当前**五指实时角度、最弱指与流畅度快照**一并发送 `POST /api/agent/chat`（`voiceMode: true`），获得 50~90 字口语回答后立即语音播报并显示在气泡中。

---

## Phase D：档案静默同步、服务器热更新与真机终验

1. **P04/P06 自动静默同步**：在 P04 保存训练报告及进入 P06 档案页时，若云服务器可达则在后台静默调用 `POST /api/sessions/sync`，成功后自动将本地记录 `syncStatus` 更新为 `synced`（保持界面清爽，仅在设置或同步图标处简洁提示）。
2. **构建同步与服务器热更新**：
   - 前端构建并同步进 Android：`npm run build` + `scripts/sync_web_to_android.ps1`；
   - 更新云服务器 `/opt/handrehab/repo/backend` 代码（若新增依赖则在服务器 `.venv/bin/pip install -r requirements.txt`），在服务器 `/opt/handrehab/repo/backend/.env` 中填入 `DASHSCOPE_API_KEY`，然后执行 `sudo systemctl restart handrehab-backend`（**只重启 `handrehab-backend`，不动其他服务**）。
3. **全量验收清单**：
   - 后端：`pytest -v` 全部通过（含 `test_voice_api.py`）；
   - 前端：`npm run lint` 0 error、`npm test` 全部通过、`npm run build` 成功；
   - 端侧：`.\gradlew.bat testDebugUnitTest` 与 `.\gradlew.bat assembleDebug` 成功；
   - 匿名安全审计：`python handrehab2027/backend/scripts/audit_anonymity.py` 返回 `0`（0 违规、0 硬编码密钥）；
   - **真机实测**：手机连接 **4G/5G 移动网络**（非同 WiFi、无 USB 线）打开 App：
     1. AI 管家自动直连 `http://134.175.40.66/handrehab` 显示在线；
     2. P05a 按住说话完成百炼 ASR 识别与 TTS 拟人播报，断网时秒切系统离线 TTS；
     3. P02 实时追踪中说出“太累了/有点痛”触发瞬时保护暂停，说出“我无名指怎么弯不过去”获得结合当前实时角度的短句语音指导；
     4. 比赛 OPPO 真机验证麦克风权限、CameraX 帧率与离线 TTS 引擎全部正常。
