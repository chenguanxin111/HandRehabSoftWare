# 系统架构与全局数据协议规范（v1.1）

本文档定义 **HandRehab2027（AI 绕指柔）** 跨端系统（`android-app`、`web-twin`、`backend`）的两阶段演进架构、UI 视觉映射规范、硬件解耦抽象、通信协议、接口契约以及云侧大模型配置规范。所有模块开发与代码审阅均以本文档为准。

---

## 1. 两阶段演进架构

系统采用 **“先手机单机离线闭环，后独立后端服务化与多端直连”** 的渐进式架构：

### 阶段一：手机纯单机离线闭环（M2 – M3 优先落地）
- **零后端、零外网、零外部大模型 API**：整套软件作为独立 Android App 运行在手机上。
- **采集与孪生**：手机后置摄像头默认朝向手部（屏幕正面朝向用户），端侧完成 MediaPipe `worldLandmarks` 推理、15-DOF 3D 角度解算与 One Euro Filter 平滑，通过本地 `WebViewAssetLoader` + JS Bridge 实时驱动复用自 M1 的 W3C 15-DOF 3D 虚拟手。
- **训练、评估与档案**：App 内完整跑通 **数字孪生训练（五指伸展、拇指对指捏合）** 与 **趣味游戏（抓取苹果）**，由端侧 TypeScript 五维评估引擎直接计算结算报告，并持久化至本地 IndexedDB / LocalStorage 档案库，支持 3D 动作回放与离线规则版方案建议。

### 阶段二：独立后端服务器 + 手机/电脑双端直连（M4 升级）
- **独立后端服务化**：`backend/`（FastAPI + SQLite）部署为独立服务（支持局域网宿主机或公网服务器，`SERVER_URL` 可配置），手机 App 与电脑 Web 端均直接与后端服务器通信。
- **双端交互与云侧智能体**：手机将本地训练档案同步上云、可选通过 WebSocket 房间把 30Hz 实时手部姿态同步到电脑大屏；云端接入本地康复知识库 RAG 与可配置 OpenAI 标准接口（测试 `LongCat-2.5` / 生产 `DeepSeek`），完成循证处方下发与共情陪伴闭环。

```mermaid
flowchart LR
    subgraph Phone["手机端 Android App (com.handrehab.twin) — M2/M3 即可独立闭环"]
        CAM["后置/前置摄像头<br/>CameraX RGBA_8888"] --> MP["MediaPipe<br/>worldLandmarks + 15-DOF + OneEuro"]
        BLE["BleGloveHandSource<br/>(预留 ESP32 BLE 5.0 槽位)"] -.-> ABS["HandDataSource 抽象层"]
        MOCK["MockGloveHandSource<br/>(仿真手套测试源)"] -.-> ABS
        MP --> ABS
        ABS -->|JS Bridge 30Hz| WV["内置 WebView (离线加载 web-twin)<br/>P01首页 · P02孪生训练 · P03游戏 · P04报告 · P06本地档案"]
    end

    subgraph Server["独立后端服务器 Backend (FastAPI + SQLite) — M4 接入"]
        API["REST API (档案同步 / 五维复核 / 基线)"]
        WS["WS Room Hub (/ws/device & /ws/viewer)"]
        RAG["康复知识库 RAG + OpenAI 标准客户端<br/>(测试 LongCat-2.5 / 生产 DeepSeek / 离线兜底)"]
        DB[("SQLite 云端档案与帧库")]
        API --> DB
        WS --> DB
        DB --> RAG
    end

    subgraph PC["电脑 Web 端 (web-twin) — M4 接入"]
        PCVIEW["大屏同步数字孪生 / 3D 回放 / 档案管理 / AI 处方工作台"]
    end

    Phone <-->|M4 可选: HTTP 同步 + WS 实时推流| Server
    PC <-->|M4: HTTP 查询 + WS 实时订阅| Server
```

---

## 2. UI 视觉体系与页面映射（对齐 `docs/UIdesign/`）

前端界面严格遵循 `docs/UIdesign/` 中 7 张 `390×844` 设计稿的视觉规范，**保持界面清爽优美，禁止在主页面堆砌大段说明小字**。

### 2.1 页面与功能映射表

| 设计稿编号 | 页面名称 | 所属分类与核心职责 | 视觉基调 | 落地阶段 |
| :--- | :--- | :--- | :--- | :--- |
| **P01** | **康复首页** | 顶部 `视觉 / 手套` 源切换、4 步引导条（01采集-02评估-03方案-04跟练）、“今日康复方案”核心卡、“开启视觉跟练”/“重新手部评估”按钮 | 浅色清爽卡片 + `#1E6BFF` | M2 |
| **P02** | **数字孪生评估与训练** | **数字孪生实时姿态展示与核心训练**：顶部状态与单指告警胶囊、3D 虚拟手实时映射真实手部动作、3 项精简指标卡（角度/协同/流畅）、训练模式切换（**五指伸展** / **拇指对指捏合**） | 深色沉浸 `#0F172A` + `#00E5FF` | M2 |
| **P03** | **游戏训练（抓取苹果）** | **趣味游戏部分**：3D/2.5D 果园抓握闯关，实时手部模型驱动采摘、单行鼓励语、大号角度与计数进度（如 `8 / 12`）、暂停与结束结算 | 深色沉浸 `#0F172A` + 翠绿 `#10B981` | M3 |
| **P04** | **训练结算报告** | 大号综合分（如 `85/100`）、较上次变化胶囊、五维雷达图、`视觉评估` 简洁标签、3 条精简康复建议、轻量化疲劳/心情反馈入口 | 浅色卡片 + `#1E6BFF` | M3 |
| **P05a** | **AI 康复助手** | 快捷标签（方案微调/动作答疑/饮食护理）、结构化方案卡片与科普卡片（如晨僵热敷指南）、底部语音/文本输入（M3 为离线规则应答，M4 升级云侧 RAG+LLM） | 浅色对话流 + `#1E6BFF` | M3（壳）/ M4（云） |
| **P05b** | **个性化康复方案** | 阶段周期/频次、阶段核心目标、每日训练时间分配、2 条精简康复贴士、“采纳并同步至首页”主按钮 | 浅色卡片 + `#1E6BFF` | M3（壳）/ M4（云） |
| **P06** | **康复档案** | 3 项汇总指标（累计训练/总时长/当前评分）、4 周趋势折线图、临床量表参考映射（Brunnstrom / FMA-UE）、近期训练记录（点击进入 **3D 动作回放**） | 浅色卡片 + `#1E6BFF` | M3（本地）/ M4（云） |

### 2.2 核心色彩与清爽排版约束
- **色彩 Token**：
  - 浅色工作区主蓝：`#1E6BFF`（次级 `#2563EB` / 浅底 `#EFF6FF`），标题深墨 `#0F172A`，次级标签 `#64748B`，边框 `#E2E8F0`。
  - 深色数字孪生/游戏舞台：背景 `#0F172A`，轨迹/主高光青 `#00E5FF` / `#00D4FF`，达标翠绿 `#10B981`，警示/偏弱珊瑚红 `#FF4D5A`，提醒琥珀 `#F59E0B`。
- **反小字堆砌准则**：
  1. 主页面底栏固定 3 个主 Tab：`训练`、`AI 助手`、`档案`（P02/P03/P04/P05b 为沉浸二级页，隐藏底栏）。
  2. 每张卡片最多展示 1 个主标题 + 2~3 个关键指标；数字突出大字号（24px~40px），标签保持 2~6 个汉字。
  3. 数据诚实详情（如“当前未接入张力通道”）、临床量表非诊断说明、开发者性能 HUD（FPS/RTT/带宽）**默认不常驻主视图**，统一收口在右上角 `ⓘ` 详情浮层或设置抽屉内。

---

## 3. 硬件采集抽象层（`HandDataSource`）

在 `android-app` 中，业务层与传输层只允许依赖统一接口 `HandDataSource`，禁止直接耦合 CameraX 或 MediaPipe 具体类：

| 实现类 | `source` 字段值 | 状态（初版） | 说明 |
| :--- | :--- | :--- | :--- |
| `VisionHandSource` | `"vision_rear"` / `"vision_front"` | **M2–M3 主力** | 默认后置摄像头，支持一键切换前置；`tension5` 与 `imu` 固定输出 `null` |
| `MockGloveHandSource` | `"mock_glove"` | **测试/联调工具** | 按固定节律生成带模拟张力的测试帧，UI 必须显式标注“仿真测试” |
| `BleGloveHandSource` | `"ble_glove"` / `"fusion"` | **预留接口（M2 建桩）** | 对接 ESP32 BLE 5.0 协议，未来接入 5 路舵机腱线张力 `tension5` 与手腕 `imu`，无缝替换视觉源 |

---

## 4. 核心数据契约（JSON Schema，与 `protocol/schema/` 对齐）

### 4.1 `HandStateFrame`（30Hz 实时手部状态帧）

```json
{
  "v": 1,
  "type": "hand_frame",
  "ts": 1733315200123,
  "seq": 1024,
  "sessionId": "sess_20261204_001",
  "source": "vision_rear",
  "handedness": "right",
  "confidence": 0.94,
  "angles15": [
    [18.2, 24.5, 12.0],
    [42.1, 68.3, 31.4],
    [38.0, 62.0, 29.1],
    [35.2, 55.4, 24.0],
    [31.0, 48.2, 20.5]
  ],
  "palmQuat": [0.02, -0.11, 0.04, 0.99],
  "wristPos": [0.0, 0.0, 0.0],
  "landmarks21": null,
  "tension5": null,
  "imu": null
}
```

**字段约束：**
- `v` (`int`): 协议版本号，固定 `1`。
- `ts` (`int64`): 采集端 Unix 毫秒时间戳。
- `seq` (`int64`): 单调递增帧序号，用于丢帧率与平滑时间基准计算。
- `sessionId` (`string | null`): 当前训练会话 ID，自由孪生预览时可为 `null`。
- `source` (`string`): 枚举 `"vision_rear" | "vision_front" | "ble_glove" | "fusion" | "mock_glove"`。
- `handedness` (`string`): 枚举 `"left" | "right" | "unknown"`。
- `confidence` (`float`): `[0.0, 1.0]`，未检测到手时为 `0.0`。
- `angles15` (`float[5][3]`): 单位为**度（°）**，0° 代表完全伸直，正值代表掌侧屈曲。顺序固定为：
  - `0`: 拇指（Thumb） `[CMC_flex, MCP_flex, IP_flex]`，范围 `[0, 70], [0, 80], [0, 90]`
  - `1`: 食指（Index） `[MCP_flex, PIP_flex, DIP_flex]`，范围 `[0, 95], [0, 110], [0, 80]`
  - `2`: 中指（Middle） `[MCP_flex, PIP_flex, DIP_flex]`，范围 `[0, 95], [0, 110], [0, 80]`
  - `3`: 无名指（Ring） `[MCP_flex, PIP_flex, DIP_flex]`，范围 `[0, 95], [0, 110], [0, 80]`
  - `4`: 小指（Pinky） `[MCP_flex, PIP_flex, DIP_flex]`，范围 `[0, 95], [0, 110], [0, 80]`
- `palmQuat` (`float[4]`): `[x, y, z, w]` 归一化四元数，描述手掌空间朝向。
- `wristPos` (`float[3]`): `[x, y, z]` 相对会话初始位置的归一化偏移，用于代偿漂移检测。
- `landmarks21` (`float[21][3] | null`): 可选字段，默认置 `null` 以保证推流轻量。
- `tension5` (`float[5] | null`): 单位 N（牛顿），无手套时**必须为 `null`**。
- `imu` (`object | null`): `{ "acc": [x,y,z], "gyro": [x,y,z] }`，无手套时**必须为 `null`**。

### 4.2 `ControlCommand`（控制与交互指令）

```json
{
  "v": 1,
  "type": "control_cmd",
  "cmd": "APPLY_PRESCRIPTION",
  "ts": 1733315210000,
  "payload": {
    "prescriptionId": "rx_001",
    "targetMode": "twin_extension",
    "focusFingers": [2],
    "targetFlexionDeg": 65,
    "holdMs": 800,
    "difficulty": 2
  }
}
```

支持指令枚举 `cmd`：`START_TASK`（`twin_extension` | `twin_pinch` | `game_orchard` | `baseline_rom` | `free_twin`）、`STOP_TASK`、`APPLY_PRESCRIPTION`、`REALTIME_COACH_TIP`、`SWITCH_CAMERA`、`PING` / `PONG`。

### 4.3 `TelemetryStats`（传输与端侧性能监控结构）

```json
{
  "fps": 29.4,
  "rttMs": 14.2,
  "uplinkKbps": 18.6,
  "downlinkKbps": 1.2,
  "dropRate": 0.003,
  "activeSource": "vision_rear",
  "roomId": "ROOM-4821"
}
```

### 4.4 `FiveDimAssessment`（五维生物力学评估报告）

在 M3 由端侧 TS 计算并生成相同结构；M4 上云同步后后端可复核与归档：

```json
{
  "sessionId": "sess_20261205_001",
  "mode": "twin_extension",
  "durationSec": 62.4,
  "overall": 85.0,
  "dimensions": {
    "rom": 86.0,
    "smoothness": 86.0,
    "synergy": 78.0,
    "compensation": 88.0,
    "completion": 87.0
  },
  "fingerRom": [64.2, 85.0, 58.1, 79.4, 75.0],
  "fingerStatus": ["green", "green", "red", "green", "yellow"],
  "weakestFinger": 2,
  "clinicalRef": {
    "brunnstromStage": "Ⅳ 期",
    "fmaUeEstimate": 52,
    "fmaUeMax": 66
  },
  "evidence": [
    {
      "dimension": "rom",
      "summary": "中指伸展幅度偏弱（58°），其余手指达基线 88% 以上。",
      "metrics": { "weakFinger": 2, "midAngleDeg": 58.1 }
    }
  ],
  "userFeedback": {
    "fatigue": 2,
    "mood": "calm",
    "note": ""
  },
  "dataHonesty": {
    "sourcesUsed": ["vision_rear"],
    "missingChannels": ["tension5", "imu"],
    "note": "本次评估完全基于端侧视觉15-DOF关节角序列计算，未接入实体手套张力与IMU通道。"
  },
  "syncStatus": "local_only"
}
```

### 4.5 `RehabPrescription`（个性化康复处方结构）

```json
{
  "prescriptionId": "rx_20261205_001",
  "targetMode": "twin_extension",
  "focusFingers": [2],
  "targetFlexionDeg": 65.0,
  "holdMs": 800,
  "difficulty": 2,
  "durationSec": 900,
  "planSummary": {
    "title": "重点 · 中指伸展",
    "cycles": 3,
    "gamesIncluded": ["抓取苹果", "拇指对指"],
    "durationMin": 15,
    "intensityLabel": "中等强度"
  },
  "rationale": "中指屈伸活动度偏弱，建议先进行五指伸展数字孪生跟练，再配合抓取苹果游戏巩固握持能力。",
  "knowledgeCitations": [
    {
      "docId": "kb_rom_ext_01",
      "title": "单指伸展与握持协同训练指南",
      "snippet": "重点手指主动伸展达标后配合任务导向抓握，有助于减少代偿。"
    }
  ],
  "encouragement": "中指更灵活了，继续保持轻松节奏！",
  "safetyNotice": "本建议仅供居家康复与手部日常养护参考，不构成医疗诊断；若出现疼痛或痉挛加重请立即停止。",
  "generatedBy": "offline_rules",
  "userConfirmed": false
}
```

---

## 5. Android WebView JS Bridge 规范（M2–M3 单机核心通信）

`web-twin` 通过检测 `window.AndroidHost` 是否存在来自动识别自身运行在 Android 内嵌 WebView 还是外部浏览器。

### 5.1 Android 注入到 Web（`window.__HANDREHAB_BRIDGE__`）
- `window.__HANDREHAB_BRIDGE__.onHandFrame(frameObj)`: 以 30Hz 传入实时 `HandStateFrame`（用于实时 3D 手部状态显示与训练判定）。
- `window.__HANDREHAB_BRIDGE__.onConnectionState(stateObj)`: `{ mode: "standalone|synced", wsConnected: boolean, serverUrl?: string, roomId?: string, cameraFacing: "rear|front", activeSource: string, captureActive: boolean }`。
- `window.__HANDREHAB_BRIDGE__.onCoachTip(tipObj)`: 透传来自远端/原生的实时提示。

### 5.2 Web 调用 Android 原生（`window.AndroidHost` via `@JavascriptInterface`）
- `AndroidHost.setCaptureActive(active: Boolean)`: 仅在进入 **P02 数字孪生 / P03 抓取苹果** 时开启摄像头与 MediaPipe 推理，回到 P01/P04/P05/P06 时自动暂停以省电降温。
- `AndroidHost.setCameraPreviewVisible(visible: Boolean)`: 展开/折叠右上角画中画相机小窗。
- `AndroidHost.switchCamera(facing: String)`: `"rear"`（默认）或 `"front"`。
- `AndroidHost.setDataSource(source: String)`: `"vision"` / `"mock_glove"` / `"ble_glove"`。
- `AndroidHost.connectBackend(serverUrl: String, roomId: String)` / `AndroidHost.disconnectSync()`: M4 启用，直连独立后端服务器。
- `AndroidHost.openQrScanner()`: M4 启用，扫码获取后端地址与房间号。
- `AndroidHost.speak(text: String)`: 可选调用 Android 原生 TTS。

---

## 6. 后端 REST & WebSocket 接口规范（M4 服务化启用）

基础前缀：REST 为 `/api/*`，健康检查 `/health`，WebSocket 为 `/ws/*`。手机 App 与电脑 Web 端在 M4 均通过配置的 `SERVER_URL` 直接访问以下统一接口：

| 方法与路径 | 用途 | 核心说明 |
| :--- | :--- | :--- |
| `GET /health` | 健康检查 | 返回 `{ "status": "ok", "llmMode": "...", "version": "1.1.0" }` |
| `GET /api/pairing/info` | 获取服务配对信息 | 自动探测局域网 IP 或使用配置的公网域名，返回 `roomId`、`wsDeviceUrl`、`wsViewerUrl`、`qrPayload` |
| `POST /api/baseline` / `GET /api/baseline/latest` | 个人 ROM 基线同步 | 同步端侧 5 指最大屈伸基线 |
| `POST /api/sessions` / `GET /api/sessions` | 训练会话创建与查询 | 查询历史评估与训练摘要 |
| `POST /api/sessions/sync` | 离线档案批量上云 | M4 新增：手机单机离线期间保存在 IndexedDB 的会话、五维报告与回放帧批量同步至后端 |
| `POST /api/sessions/{id}/complete` | 结算与后端五维复核 | 校验并存储 `FiveDimAssessment` 与用户主观反馈 |
| `GET /api/sessions/{id}/replay` | 获取 3D 动作回放帧 | 返回录制的 `HandStateFrame[]` 与关键事件标记 |
| `POST /api/agent/prescribe` | RAG + LLM 生成处方 | 结合档案、知识库与疲劳反馈输出结构化 `RehabPrescription` |
| `POST /api/agent/prescribe/{rxId}/confirm` | 记录用户自主决策 | `accept` / `adjust` / `dismiss` |
| `POST /api/agent/chat` | 智能体对话陪伴 | 返回带知识引用的回答与科普卡片（如晨僵热敷指南） |
| `WS /ws/device/{roomId}` | 手机采集端推流通道 | 接收 `HandStateFrame` 写入房间与数据库、处理 `PING/PONG`、下发 `ControlCommand` |
| `WS /ws/viewer/{roomId}` | 电脑/大屏展示订阅 | 实时广播 `HandStateFrame`、`TelemetryStats`、`ControlCommand` |

---

## 7. 云侧大模型 API 配置规范（M4 启用，OpenAI 标准接口）

后端智能体统一通过官方 `openai` Python SDK 调用标准 `chat.completions` 协议，通过环境变量切换模型提供商，**严禁硬编码 API Key**。

### 7.1 `backend/.env.example` 标准字段

```dotenv
# 运行环境
APP_HOST=0.0.0.0
APP_PORT=8000
SQLITE_PATH=./data/handrehab.db

# LLM 运行模式: openai_compat | offline_rules
LLM_MODE=openai_compat

# --- 预设 1：前期测试（LongCat-2.5，默认示例） ---
LLM_PROVIDER=longcat
LLM_BASE_URL=https://api.longcat.chat/openai/v1
LLM_MODEL=LongCat-2.5
LLM_API_KEY=your_longcat_api_key_here

# --- 预设 2：稳定部署（DeepSeek，上线时取消下方注释并替换上方即可） ---
# LLM_PROVIDER=deepseek
# LLM_BASE_URL=https://api.deepseek.com/v1
# LLM_MODEL=deepseek-chat
# LLM_API_KEY=your_deepseek_api_key_here

LLM_TIMEOUT_SEC=15
LLM_TEMPERATURE=0.3
```

### 7.2 容错与安全护栏
1. 处方生成要求返回严格 JSON（解析失败最多自动重试 1 次）。
2. 当 `LLM_API_KEY` 为空、网络超时或输出非法 JSON 时，自动无缝降级至 `OfflineRulePrescriptionEngine`（`generatedBy: "offline_rules"`）。
3. 返回前必须经过 `PrescriptionSafetyGuard` 校验（目标屈曲角限幅 `[20°, 90°]`，`fatigue >= 4` 强制降低强度与时长）。
