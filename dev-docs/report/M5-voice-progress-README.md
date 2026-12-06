# M5 语音交互 · 当前进度与云端语音服务接口说明（README）

- **更新时间**：2026-12-06 16:10（按用户要求在此刻暂停开发）
- **对应计划**：[M5-voice-companion-and-cloud-binding.md](../plans/M5-voice-companion-and-cloud-binding.md)
- **一句话状态**：云端语音服务（ASR / TTS / 语音模式问答）已开发、部署并实测可用；手机端 AI 助手页的"说话 → 识别 → 回答 → 播报"链路在小米真机上跑通过一次；**当前手机上安装的版本（15:58 构建）录音界面有 2 个未修复问题**（见第五节）。
- **代码状态**：全部改动都在工作区，**尚未 git 提交**。

---

## 一、状态总览

| 模块 | 内容 | 状态 | 验证方式 |
| :--- | :--- | :--- | :--- |
| Phase A | 前端默认直连云服务器 `http://134.175.40.66/handrehab`，旧缓存自动迁移，WebSocket 地址自动推导 | 已完成 | 单测 + 真机日志（启动即请求云端 `/health`） |
| Phase B.1 | 后端 `/api/agent/asr`、`/api/agent/tts`、`/chat` 的 `voiceMode`、`/health` 语音字段、TTS 缓存 | 已完成并部署 | `pytest` 36 通过；真 Key 冒烟；服务器端闭环 |
| Phase B.2 | Android 录音底座 `AudioRecord`、系统 TTS 状态回调、桥接、麦克风权限 | 已完成 | Gradle 编译通过，JVM 单测 39 通过；小米真机录音成功 |
| Phase B.3 | 前端 `voiceBridge` / `backendClient`（云端 ASR + TTS，失败切系统 TTS，播报缓存） | 已完成 | `npm run lint` 0 error；`npm test` 75 通过 |
| 助手页 UI | 点按启停、长按说话、上滑取消、录音舞台（仿 DeepSeek） | **有问题** | 录音舞台白色不可见（见第五节） |
| Phase C | P02 数字孪生页实时语音互动（节拍教练、纠偏、双层指令路由） | **未开始** | — |
| Phase D | P04/P06 自动静默同步、OPPO 真机验收、全量验收清单 | **未开始** | — |

---

## 二、云端语音服务接口

### 2.1 基础信息

| 项 | 值 |
| :--- | :--- |
| REST Base URL | `http://134.175.40.66/handrehab`（Nginx 反代到 `127.0.0.1:8090`） |
| 服务器代码目录 | `/opt/handrehab/repo/backend` |
| 服务 | `handrehab-backend.service`（单进程，仅监听 `127.0.0.1:8090`） |
| 语音上游 | 阿里云百炼 DashScope，端点 `https://dashscope.aliyuncs.com`（实测可用，无需带 WorkspaceId 的域名） |
| 鉴权 | 端侧无需鉴权；百炼 Key 只存在服务器 `.env` |

### 2.2 环境变量（`backend/.env`）

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DASHSCOPE_API_KEY` | 空 | **必填**。留空时 `/asr`、`/tts` 返回 503，端侧自动切系统 TTS / 常问面板 |
| `DASHSCOPE_BASE_URL` | `https://dashscope.aliyuncs.com` | 计划里没有，核对文档后新增 |
| `VOICE_ASR_MODEL` | `qwen-audio-3.1-asr-flash` | |
| `VOICE_TTS_MODEL` | `qwen-audio-3.1-tts-flash` | 按用户决定用 `tts-flash`，不是计划里的 `tts-next` |
| `VOICE_TTS_VOICE` | `longanlingxin_v3.1`（龙安灵心，女） | 计划里的 `Chelsie` 不在该模型音色列表内 |
| `VOICE_TTS_FORMAT` | `mp3` | 可选 `mp3` / `wav` |
| `VOICE_TTS_SAMPLE_RATE` | `24000` | 计划里没有 |
| `VOICE_TIMEOUT_SEC` | `20` | 调百炼的超时 |

### 2.3 `GET /health`

在原有字段基础上新增 4 个语音字段，不泄露密钥：

```json
{
  "status": "ok",
  "llmMode": "openai_compat", "llmProvider": "longcat", "llmModel": "LongCat-2.5", "llmConfigured": true,
  "voiceConfigured": true,
  "voiceAsrModel": "qwen-audio-3.1-asr-flash",
  "voiceTtsModel": "qwen-audio-3.1-tts-flash",
  "voiceTtsVoice": "longanlingxin_v3.1",
  "version": "1.0.0"
}
```

端侧用 `voiceConfigured` 决定是否优先走云端 TTS。

### 2.4 `POST /api/agent/asr` — 语音识别

把手机录的 **16kHz 单声道 16bit WAV** 转成带标点的中文。支持两种请求体：

```bash
# 方式一：multipart/form-data（任意字段名，带 WAV 文件）
curl -X POST http://134.175.40.66/handrehab/api/agent/asr -F "file=@speech.wav;type=audio/wav"

# 方式二：JSON，WAV 的 base64（App 当前用这种方式）
curl -X POST http://134.175.40.66/handrehab/api/agent/asr \
  -H "Content-Type: application/json" -d '{"audioBase64":"UklGR..."}'
```

**成功**（HTTP 200）：

```json
{ "text": "早上起来手指发僵，训练前怎么热敷？", "model": "qwen-audio-3.1-asr-flash", "fallback": false }
```

**失败**：统一返回 `{"code": "...", "message": "..."}`，`code` 稳定，端侧据此降级。

| HTTP | `code` | 含义 |
| :--- | :--- | :--- |
| 413 | `asr_audio_too_large` | 请求体超过 4 MB |
| 415 | `asr_unsupported_media_type` | 既不是 multipart 也不是 JSON |
| 400 | `asr_invalid_request` / `asr_invalid_audio` | JSON 字段不合法 / base64 解不开 / 内容为空 |
| 503 | `asr_not_configured` | 服务器没配 `DASHSCOPE_API_KEY` |
| 503 | `asr_timeout` | 百炼超时 |
| 503 | `asr_network_error` | 服务器连不上百炼 |
| 503 | `asr_upstream_error` | 百炼返回非 200（**静音录音目前会落到这里，见第五节问题 2**） |
| 503 | `asr_empty_transcript` | 百炼返回了空文本 |
| 503 | `asr_internal_error` | 其他未预期异常 |

上游细节：`POST {DASHSCOPE_BASE_URL}/api/v1/services/aigc/multimodal-generation/generation`，音频以 `data:audio/wav;base64,...` 放在 `input.messages[0].content[0].input_audio.data`，`parameters = {"format":"wav","sample_rate":"16000"}`，文本取自 `output.text`。

### 2.5 `POST /api/agent/tts` — 语音合成

```bash
curl -X POST http://134.175.40.66/handrehab/api/agent/tts \
  -H "Content-Type: application/json" \
  -d '{"text":"慢慢握紧，保持一秒，再完全张开。","voice":"longanlingxin_v3.1"}' \
  -o reply.mp3
```

| 字段 | 必填 | 约束 |
| :--- | :--- | :--- |
| `text` | 是 | 1~600 字。服务端会先清理 Markdown / HTML（粗体、标题、链接、表格分隔行、列表符号等） |
| `voice` | 否 | 最长 64，字符限定 `[A-Za-z0-9_.-]`；不传用 `VOICE_TTS_VOICE` |

**成功**（HTTP 200）：响应体直接是音频字节。
- `Content-Type: audio/mpeg` 或 `audio/wav`（随 `VOICE_TTS_FORMAT`）
- `X-Voice-Model: qwen-audio-3.1-tts-flash`（便于排查）
- `Cache-Control: no-store`

**失败**（HTTP 503，触发端侧切系统 TTS）：

| `code` | 含义 |
| :--- | :--- |
| `tts_not_configured` | 没配 Key |
| `tts_failed` | 合成失败、返回里没有音频地址、音频地址不安全、下载失败、音频过大 |

参数校验失败返回 FastAPI 默认的 422。

**缓存**：服务进程内 LRU，最多 128 条，键为 `(模型, 音色, 格式, 采样率, 清洗后的文本)`。实测同一句首次 0.82 s，之后 0.002 s。

上游细节：`POST {DASHSCOPE_BASE_URL}/api/v1/services/audio/tts/SpeechSynthesizer`，请求体 `{"model":..., "input":{"text","voice","format","sample_rate"}}`；非流式返回的是**临时音频 URL**（`output.audio.url`，24 小时有效，而且是明文 `http://`），服务端统一升级为 https 后下载再转发。下载前会拒绝本机 / 内网地址，避免访问服务器上的其他服务。

### 2.6 `POST /api/agent/chat` 的 `voiceMode`

请求体新增可选字段 `voiceMode: bool`（默认 `false`），其余字段不变：

```json
{ "userId": "default_user", "handedness": "left", "message": "我无名指怎么弯不过去", "voiceMode": true }
```

开启后：
- 系统提示词改为"50~90 字口语化短句，不要表格 / 编号列表 / Markdown"；
- `max_tokens` 从 2048 降到 280；
- 回复超过 100 字时按**整句**截断（不会断在半句）；
- 离线规则回复也用口语化短版，并以"以上仅供参考，不能替代医生诊断。"结尾。

响应结构不变。实测 LongCat 在语音模式下首字延迟约 4~11 s，这是目前语音问答最大的等待来源。

### 2.7 冒烟脚本

```bash
cd backend
.venv/Scripts/python.exe scripts/voice_smoke_test.py      # 本机
.venv/bin/python scripts/voice_smoke_test.py               # 服务器上
```

流程：生产配置合成一句 → 强制 16kHz WAV 再合成 → 喂给 ASR → 比对相似度。脚本只打印是否配置了 Key，不输出 Key。

### 2.8 真 Key 实测结论（Mock 测不出来、只有真调才知道的）

| 结论 | 证据 |
| :--- | :--- |
| 端点 `https://dashscope.aliyuncs.com` 可用 | 冒烟通过，不需要计划里担心的 WorkspaceId 域名 |
| 音色 `longanyan_v3.1`（龙颜）**不可用** | 在官方列表里，但无论 wav / mp3 一律 `400 InvalidParameter [cosyvoice:]Engine error [411]` |
| 可用音色（已实测） | `longanlingxin_v3.1` 龙安灵心、`longanhuan_v3.1` 龙安欢、`yuxiaoyun_v3.1` 于小云 |
| 百炼音频地址是明文 http | 实测 `http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/...`，https 可直接访问 |
| 静音音频的 ASR 返回 | `400 {"code":"CLIENT_ERROR","message":"ASR_RESPONSE_HAVE_NO_WORDS"}` |
| 延迟 | 服务器 → 百炼：TTS 0.9 s、ASR 0.8 s；本机 → 公网 TTS 1.33 s；识别相似度 92% |

---

## 三、端侧链路（App ↔ 云端）

### 3.1 调用顺序

```
点按 / 长按麦克风按钮
  → AndroidHost.startAudioRecord(holdMode)            Web → 原生
  → onAudioRecordStarted / onAudioRms(约10Hz)         原生 → Web
  → AndroidHost.stopAudioRecord()                     Web → 原生
  → onAudioRecorded(base64Wav)                        原生 → Web
  → POST /api/agent/asr                               Web → 云
  → POST /api/agent/chat (voiceMode=true)             Web → 云
  → POST /api/agent/tts  → 失败则 AndroidHost.speak   Web → 云 / 原生
  → onTtsState("start" | "done" | "error")            原生 → Web
```

### 3.2 Web 调原生：`window.AndroidHost`

| 方法 | 返回 | 说明 |
| :--- | :--- | :--- |
| `startAudioRecord(holdMode?: boolean)` | `"ok"` / `"pending_permission"` / `"busy"` | `holdMode=true` 为按住说话：不静音自动停录。首次调用会弹系统权限框，返回 `pending_permission` |
| `stopAudioRecord()` | `"ok"` | 正常停录，结果经 `onAudioRecorded` 回传 |
| `cancelAudioRecord()` | `"ok"` | 取消并丢弃录音 |
| `speak(text)` | `boolean` | 系统 TTS；`false` 表示引擎不可用 |
| `stopSpeak()` | — | 停止系统 TTS |

原计划里的 `startListening` / `stopListening` 从未在原生实现，已从前端删除。

### 3.3 原生回调 Web：`window.__HANDREHAB_BRIDGE__`

| 回调 | 参数 | 说明 |
| :--- | :--- | :--- |
| `onAudioRecordStarted()` | — | 麦克风已开始采集 |
| `onAudioRms(rms)` | `number`，0~1 | 约 10Hz，驱动声纹 |
| `onAudioRecorded(base64Wav)` | `string` | 完整 WAV 的 base64（44 字节 RIFF 头） |
| `onAudioRecordNoSpeech()` | — | 没检测到说话，录音已丢弃，不会调云端 |
| `onAudioRecordCancelled()` | — | 录音被取消（页面取消或 App 退到后台） |
| `onAudioRecordError(reason)` | `"permission_denied"` / `"mic_unavailable"` / `"mic_error"` | 录音失败 |
| `onTtsState(state)` | `"start"` / `"done"` / `"error"` | 系统 TTS 播报状态 |

与计划文档的差异：新增了 `onAudioRecordStarted`、`onAudioRecordNoSpeech`、`onAudioRecordCancelled`、`onAudioRecordError`；`onAudioRms`、`onAudioRecorded`、`onTtsState` 与计划一致。

### 3.4 原生录音参数（`AudioRecorderController`）

| 参数 | 值 |
| :--- | :--- |
| 采样 | `AudioRecord`，16kHz，单声道，16bit，`AudioSource.MIC` |
| 最长录音 | 30 秒自动停 |
| 静音自动停 | 检测到说话后静音 2 秒（按住模式关闭） |
| 没人说话 | 6 秒自动停（按住模式关闭） |
| 判定说话的门限 | `max(0.015, 噪声底 × 2.5)` |
| 判定"完全没说话"的峰值门限 | `0.006`（**偏低，见第五节问题 2**） |

### 3.5 前端 `voiceBridge.ts` 对外接口

| 函数 | 说明 |
| :--- | :--- |
| `speakText(text, onEnd?)` | 优先云端 TTS，失败 / 超时（6 s）/ 离线秒切系统 TTS；失败后退避 20~60 s 不再请求云端 |
| `speakLocalText(text, onEnd?)` | 只用系统 TTS（低延迟场景） |
| `stopSpeaking()` / `isSpeaking()` / `subscribeSpeaking(cb)` | 统一播报状态 |
| `setCloudTtsAvailable(bool \| null)` | 页面健康探测后调用；`false` 时直接走系统 TTS |
| `clearTtsCache()` | 清空本地播报缓存（内存 LRU，60 条，按文本键） |
| `startVoiceInput(callbacks, { hold? })` | 开始一次语音识别，不可用返回 `false` |
| `finishVoiceInput()` / `cancelVoiceInput()` | 结束并识别 / 取消 |

`callbacks`：`onStart`、`onLevel`、`onTranscribing`、`onResult`、`onNoSpeech`、`onError`、`onEnd`。

---

## 四、服务器部署记录（2026-12-06）

只动了 handrehab 自己的目录和 `handrehab-backend.service`，没有碰其他服务、端口或 Nginx 路由。

1. 备份：`/opt/handrehab/repo/backend/app.bak-20261206-153634`，以及同时间戳的 `.env.bak-*`、`requirements.txt.bak-*`、`pyproject.toml.bak-*`。
2. 覆盖前比对：服务器上 8 个待覆盖文件与本地 git HEAD 的 md5 完全一致，没有服务器独有的热修复。
3. 上传：`app/config.py`、`app/main.py`、`app/models/schemas.py`、`app/api/agent.py`、`app/agent/coach_service.py`、`app/agent/voice_service.py`（新）、`requirements.txt`、`pyproject.toml`、`.env.example`、`tests/test_voice_api.py`（新）、`scripts/voice_smoke_test.py`（新）。
4. 服务器 venv 安装了新依赖 `python-multipart 0.0.34`（解析 multipart 上传需要）。
5. 服务器 `.env` 追加了 `DASHSCOPE_API_KEY`（经 stdin 传输，未回显）。
6. `sudo systemctl restart handrehab-backend`，共重启两次（第二次是更新 TTS 缓存）。

**回滚**：

```bash
ssh tencent
cd /opt/handrehab/repo/backend
rm -rf app && mv app.bak-20261206-153634 app
cp -p .env.bak-20261206-153634 .env
cp -p requirements.txt.bak-20261206-153634 requirements.txt
cp -p pyproject.toml.bak-20261206-153634 pyproject.toml
sudo systemctl restart handrehab-backend
```

---

## 五、已知问题（暂停时仍未修复）

### 问题 1：录音界面是白色的，看不清（当前手机上的版本）

**现象**：开始录音后，提示文字、声纹条和麦克风按钮都是白色，叠在浅色页面上几乎看不见；仿 DeepSeek 的底部蓝色光晕完全没有出现。

**已测得的事实**：在手机页面里临时注入同类的光晕元素并测量，它的位置是 `[left=0, top=835, width=400, height=0]`，视口为 `400 × 835`——**光晕高度为 0**。该元素样式是 `position: fixed; bottom: 0; height: 44vh`，所以怀疑是这台 WebView 里 `vh` 算成了 0；这一点尚未单独确认。

**连带的两个错误**：我把提示文字、声纹条和录音中的按钮都做成了白色，指望蓝色光晕在后面衬底，光晕没出来就全部不可见；而录音中的按钮背景又改成了半透明白，等于白底白字。

**建议的修法**（未做）：光晕不要用 `vh`，改成固定像素高度，或改成页面内的普通流式块；在光晕确认可见之前，文字和按钮先用深色 / 品牌蓝，保证任何情况下可读。

### 问题 2：不说话时仍提示"云端语音识别服务返回错误"

**期望**：提示"没有识别到您说的话哦"。

**原因（两条都已查实，都还没改）**：
- 这台小米静音时的底噪峰值实测是 `0.0125`，而原生"完全没说话"的峰值门限设的是 `0.006`，静音片段被当成"可能有声音"送去了云端。
- 百炼对静音音频返回 `400 CLIENT_ERROR / ASR_RESPONSE_HAVE_NO_WORDS`，后端把它归到了 `asr_upstream_error`。

**建议的修法**（未做）：
- 后端：把上游的 `ASR_RESPONSE_HAVE_NO_WORDS` 单独映射成 `asr_no_speech`，这是不依赖麦克风灵敏度的兜底；
- 原生：峰值门限从 `0.006` 提到约 `0.03`；
- 前端：收到 `asr_no_speech` / `onAudioRecordNoSpeech` 时提示"没有识别到您说的话哦"（前端的这条分支已经写好，只是没被触发）。

### 问题 3：`.env.example` 注释不准确

注释里把 `longanfengyue_v3.1`、`xunanchuan_v3.1` 也列成了"已实测可用"，实际只测过 `longanlingxin_v3.1`、`longanhuan_v3.1`、`yuxiaoyun_v3.1`。（写这份 README 时已顺手把注释改成"官方列表在列、未实测"。）

### 尚未验证的事项

- **4G 下用默认云地址**：15:34 那次真机成功走的是 USB 本地后端（`adb reverse`），默认云地址只验证到了启动时请求 `/health`，没有在 4G 下完整跑一遍语音。
- **手机端播报缓存**：只有单元测试，没在真机上验证"同一句第二次不请求网络"。
- **上滑取消**：长按录音在真机日志里确认能启动原生录音（`hold=true`）并走了取消分支，但变红等视觉效果没有验证。
- **OPPO 比赛机**：麦克风权限、离线中文 TTS 引擎都没测。小米上系统 TTS 引擎是 `com.xiaomi.mibrain.speech`，初始化成功。
- **是否真的听到声音**：日志能证明 `/tts` 返回 200 且音频开始播放，但没有人确认过听感。

---

## 六、真机验证时间线（小米 23127PN0CC，经 USB 本地后端）

| 时间 | 事件 | 结果 |
| :--- | :--- | :--- |
| 15:34:44 | 点麦克风，首次弹权限框 | 15:34:46 授权 |
| 15:34:47 ~ 51 | 录音 3.88 s | WAV 124,204 字节 |
| 15:34:51 | `POST /api/agent/asr` | 200，约 1.1 s |
| 15:34:52 | `POST /api/agent/chat` | 200，约 3.9 s |
| 15:34:56 | `POST /api/agent/tts` | 200，走云端音频，未降级 |
| 15:59:17 | 长按（`hold=true`） | 原生录音启动，15:59:19 取消 |
| 16:00:18 | 点按后不说话 | 5.95 s 后自动停，但仍送云端并报错（问题 2） |

---

## 七、本机遗留的进程与文件

- **本地后端仍在运行**：`127.0.0.1:8000`（uvicorn，后台任务）。手机若还选着"USB 本地调试"就依赖它；不需要时结束该进程即可。
- **adb**：`adb reverse tcp:8000 tcp:8000` 仍生效；`adb forward tcp:9222`（WebView 调试）用完请 `adb forward --remove tcp:9222`。
- **仓库根目录下我生成的临时文件**（未被 git 跟踪，可直接删）：`build_android_log.txt`、`build_web_log.txt`、`local_backend_log.txt`、`logcat_voice.txt`。
- **系统临时目录**：`%TEMP%\handrehab_diag`（排查脚本与截图）、`%TEMP%\handrehab_voice_smoke`（冒烟生成的音频，可试听音色）。
- **手机上安装的版本**：15:58 构建，即带问题 1 的版本。

---

## 八、与原计划的差异汇总

| 项 | 计划 | 实际 | 原因 |
| :--- | :--- | :--- | :--- |
| TTS 模型 | `qwen-audio-3.1-tts-next` | `qwen-audio-3.1-tts-flash` | 用户确认；`tts-next` 属于另一套音频生成接口 |
| 默认音色 | `Chelsie` | `longanlingxin_v3.1` | `Chelsie` 不在模型音色列表内 |
| 新增环境变量 | — | `DASHSCOPE_BASE_URL`、`VOICE_TTS_FORMAT`、`VOICE_TTS_SAMPLE_RATE` | 端点与格式需要可配 |
| 新依赖 | — | `python-multipart` | 解析 multipart 上传 |
| 桥接回调 | `onAudioRms` / `onAudioRecorded` / `onTtsState` | 另加 `onAudioRecordStarted` / `NoSpeech` / `Cancelled` / `Error` | 前端需要知道权限、取消、失败 |
| 语音提问的回答 | 未指定 | 50~90 字短答 + 100 字整句截断 + 即时应答"好的，您稍等。" | 大模型首次实测回了 170 字、等了 10 秒 |
| 缓存 | 未要求 | 服务端 LRU 128 条 + 手机内存 60 条 | 用户要求 |

---

## 九、恢复开发时的建议顺序

1. 先修问题 1（光晕高度为 0 → 录音界面不可见），这是当前最影响使用的问题。
2. 再修问题 2（静音识别），后端一行映射 + 原生一个阈值。
3. 真机确认 4G 默认云地址完整跑一遍。
4. 之后才进入 Phase C（P02 实时语音互动）。
