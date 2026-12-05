# Milestone 1 第一阶段实现报告：Monorepo 骨架、中枢后端与 15-DOF 3D 数字孪生

- **项目名称**：AI 绕指柔（HandRehab2027）
- **所属里程碑**：M1（对应计划：[M1-foundation-and-3d-twin.md](../plans/M1-foundation-and-3d-twin.md)）
- **基线协议**：[01-architecture-and-protocol.md](../01-architecture-and-protocol.md) v1.0
- **完成状态**：已完成全部开发、单元测试、构建与端到端实机联调验证

---

## 1. 交付范围与文件清单

严格遵守目录边界，仅在 `handrehab2027/` 下新建 `protocol/`、`backend/`、`web-twin/` 与本报告目录，**未改动**任何历史工程或赛题资料目录。

### 1.1 `handrehab2027/protocol/`（跨端数据契约）
| 文件路径 | 说明 |
| :--- | :--- |
| `protocol/schema/hand_state_frame.schema.json` | JSON Schema Draft 2020-12：严格校验 `5×3` `angles15`、四元数、可选 `landmarks21`，并通过 `if/then` 规则强制纯视觉模式下 `tension5` 与 `imu` 必须为 `null` |
| `protocol/schema/control_command.schema.json` | JSON Schema Draft 2020-12：覆盖 `START_TASK / STOP_TASK / APPLY_PRESCRIPTION / REALTIME_COACH_TIP / SWITCH_CAMERA / PING / PONG` |
| `protocol/schema/rehab_prescription.schema.json` | JSON Schema Draft 2020-12：含 `targetFlexionDeg ∈ [15, 95]` 安全上限、`knowledgeCitations` 与 `userConfirmed` |
| `protocol/samples/sample_hand_frame.json` | 符合契约的 `vision_rear` 样例帧（`tension5: null`, `imu: null`） |

### 1.2 `handrehab2027/backend/`（FastAPI 中枢后端与模拟发包器）
| 文件路径 | 说明 |
| :--- | :--- |
| `backend/pyproject.toml` / `requirements.txt` | Python 3.11+ 依赖与 `pytest` 配置 |
| `backend/.env.example` | 标准 OpenAI 兼容配置模板（预设 `LongCat-2.5` 与 `DeepSeek` 切换，零硬编码密钥） |
| `backend/app/config.py` | 环境变量与 `.env` 不可变配置加载器 |
| `backend/app/db.py` | SQLite（WAL 模式）会话与帧录制持久化管理器（`sessions`、`session_frames`、`baselines`） |
| `backend/app/models/schemas.py` | Pydantic v2 协议模型，与 JSON Schema 严格对齐并强制视觉模式数据诚实校验 |
| `backend/app/ws/room_hub.py` | WebSocket 房间转发枢纽（设备推流校验、零等待扇出广播、3600 帧环形缓冲、15 帧批量落库、PING/PONG、1Hz 真实 `TelemetryStats` 推送与空房间自动回收） |
| `backend/app/api/pairing.py` | `GET /api/pairing/info`：局域网 IPv4 优先级自动探测（优先 RFC 1918 私网段，规避 `127.0.0.1` 与代理 TUN 网卡 `198.18.0.0/15`）及 QR 载荷生成 |
| `backend/app/api/sessions.py` | `POST /api/sessions`、`GET /api/sessions`、`GET /api/sessions/{id}/replay`（自动刷盘并提取起始/峰值/结束事件标记） |
| `backend/app/main.py` | FastAPI 入口、CORS、生命周期管理、`/health` 与 `/ws/device/{roomId}`、`/ws/viewer/{roomId}` |
| `backend/scripts/mock_hand_sender.py` | CLI 30Hz 模拟发包器（支持 `--room`、`--pattern {fist,wave,pinch}`、`--fps`、`--handedness`、`--session`、`--duration`，显式标注 `source: "mock_glove"`） |
| `backend/tests/test_protocol_models.py` | JSON Schema + Pydantic 双向契约与数据诚实单测 |
| `backend/tests/test_ws_hub.py` | REST、局域网 IP 优先级、WS 广播、PING/PONG、指令转发与会话录制回放集成测试 |

### 1.3 `handrehab2027/web-twin/`（React + TypeScript + Three.js 15-DOF 3D 数字孪生）
| 文件路径 | 说明 |
| :--- | :--- |
| `web-twin/vite.config.ts` | 配置 `base: "./"` 相对路径产物，兼容静态部署与 Android `WebViewAssetLoader`；配置 `/api`、`/health`、`/ws` 开发代理 |
| `web-twin/src/types/protocol.ts` | 全量 TypeScript 协议与 Bridge 类型定义 |
| `web-twin/src/twin/handKinematics.ts` | 15-DOF 运动学纯函数：度/弧度转换、解剖限幅、左右手镜像对称、拇指自然外展与对指映射、帧率无关阻尼插值与最短路径四元数 SLERP |
| `web-twin/public/models/webxr-hand/` | W3C 官方 MIT 协议轻量化骨骼蒙皮手模（`right.glb` 91.8 KB、`left.glb` 92.4 KB，源自 `@webxr-input-profiles/assets`），纯本地打包支持 Android `WebViewAssetLoader` 离线加载 |
| `web-twin/src/twin/webxrHandRig.ts` | W3C WebXR 25 关节骨骼正向运动学求解器：将 15-DOF 屈曲角与大拇指自然掌侧对指/抬升精准映射到左右手骨骼，确保握拳零穿模与对指指尖对齐 |
| `web-twin/src/twin/HandRig3D.tsx` | 15-DOF 真实解剖蒙皮虚拟手（60fps `useFrame` 平滑阻尼插值、左右手原生骨骼切换、按手指粗细贴合的绿/黄/红临床状态指环、卸载自动释放 GPU 资源） |
| `web-twin/src/twin/GhostHandOverlay.tsx` | 半透明蓝绿色目标姿势引导手，与实体手共享同一套 `palmQuat`、`wristPos` 与 `scale` 坐标系实现毫米级手掌对齐 |
| `web-twin/src/twin/TwinSceneCanvas.tsx` | 纯离线三点医疗级影棚布光与 `OrbitControls`（无任何外部 HDRI/CDN 网络请求） |
| `web-twin/src/adapters/androidBridge.ts` | 严格实现 `window.__HANDREHAB_BRIDGE__` 与 `window.AndroidHost` 封装 |
| `web-twin/src/adapters/frameSource.ts` | 统一帧源适配器（Android 单机 Bridge 优先 -> WS `/ws/viewer/{roomId}` 自动重连与心跳 -> 显式标注的本地演示流；内置 3600 帧本地回放缓冲） |
| `web-twin/src/components/TopStatusBar.tsx` | 极简三段式顶栏（诚实数据源角标、统一实时遥测胶囊、核心操作入口） |
| `web-twin/src/components/PairingModal.tsx` | 局域网配对二维码弹窗（`qrcode.react` SVG 渲染、切换/随机房间、复制推流 URL） |
| `web-twin/src/components/DebugDrawer.tsx` | 折叠式双标签控制面板（“姿态与引导” + “15-DOF 单指聚焦微调与状态着色”） |
| `web-twin/src/components/ReplayBar.tsx` | 动作回放控制条（进入/退出回放、播放/暂停、`0.25x~2x` 倍速、进度条拖动与云端会话加载） |
| `web-twin/src/App.tsx` / `src/index.css` | 响应式双形态主壳（`< 768px` 手机/WebView 紧凑布局与 `>= 768px` 桌面大屏工作台） |
| `web-twin/tests/handKinematics.test.ts` | 运动学转换、限幅、左右手对称性、插值与模拟动作边界单元测试 |

---

## 2. 验收测试与实测结果

### 2.1 后端自动化测试（`pytest -v`）
- **执行命令**：`backend\.venv\Scripts\pytest.exe -v backend\tests`
- **实测结果**：**14 passed in 0.49s**
  - `test_sample_hand_frame_validates_against_schema_and_pydantic`：PASSED
  - `test_vision_mode_rejects_fabricated_tension_and_imu`：PASSED（验证纯视觉下伪造 `tension5`/`imu` 被 Schema 与 Pydantic 双重拦截）
  - `test_mock_glove_allows_tension5_and_imu`：PASSED
  - `test_invalid_angles15_dimensions_or_range_rejected`（4 组参数化用例：`4×3`、`5×2`、`5×4`、角度越界）：4/4 PASSED
  - `test_control_command_schema_and_model`：PASSED
  - `test_rehab_prescription_schema_and_model`：PASSED（含 `targetFlexionDeg > 95°` 安全上限拦截）
  - `test_lan_ipv4_priority_prefers_rfc1918_over_tun`：PASSED
  - `test_health_and_pairing_info`：PASSED
  - `test_ws_device_to_viewer_broadcast_and_ping_pong`：PASSED
  - `test_ws_rejects_malformed_frame_without_broadcast`：PASSED
  - `test_session_recording_and_replay_roundtrip`：PASSED（验证 20 帧 WS 录制写入 SQLite 并按序完整回放）

### 2.2 前端类型检查、单元测试与构建
- **执行命令**：`npm run lint`（`tsc --noEmit && eslint src tests`）
  - **实测结果**：**0 errors, 0 warnings**
- **执行命令**：`npm test`（`vitest run`）
  - **实测结果**：**1 test file, 11 passed in 13ms**（含 W3C WebXR 25 关节 FK 严格共面验证：食指/中指/无名指/小指四指依次对指的前后掌侧深度误差均 `≤ 0.1 mm`、左右偏移 `≤ 1.2 mm`，仅在上下方向留出 `15.6~17.3 mm` 清晰微缝零交叠、零穿模；握拳时拇指相对弯曲指节保持 `> 12 mm` 掌侧净空）
- **执行命令**：`npm run build`（`tsc --noEmit && vite build`）
  - **实测结果**：**构建成功（3.19s）**
  - **相对路径产物核查（`dist/index.html`）**：
    - `script src="./assets/index-ClzK1sxw.js"`
    - `link href="./assets/three-BZeSWOql.js"`
    - `link href="./assets/index-AgOmFnoF.css"`
    - 模型资源：`./models/webxr-hand/right.glb`（91.8 KB）与 `./models/webxr-hand/left.glb`（92.4 KB），全部为 `./` 相对路径，可直接嵌入 Android `assets/web-twin/` 供 `WebViewAssetLoader` 离线加载。

### 2.3 端到端联调实测（Backend + Vite + `mock_hand_sender.py` + 浏览器）
使用 `uvicorn app.main:app` + `vite` + `python scripts/mock_hand_sender.py --room DEMO --pattern wave --fps 30` 实测联动：
- **实时传输指标**：
  - 浏览器实测帧率：**29.6 Hz**（目标 30Hz）
  - 往返延迟（RTT）：**1.7 ms ~ 3.8 ms**
  - 数据源诚实标识：顶栏自动显示 **`仿真测试流 (mock_glove)`**
  - 控制台日志：**0 errors**
- **回放功能验证**：
  - 停止 `mock_hand_sender.py` 后，底部 `ReplayBar` 保留完整本地缓冲帧（实测 `173 / 173 帧`），点击“进入回放”后状态切换为 `动作回放模式`，支持进度条拖动、播放/暂停与 `0.25x / 0.5x / 1x / 2x` 倍速回放，并支持从后端 `/api/sessions/{id}/replay` 加载持久化历史会话。
- **配对二维码验证**：
  - `GET /api/pairing/info?roomId=DEMO` 自动识别本机真实局域网 IP（实测 `192.168.213.253`），弹窗成功渲染标准 SVG 二维码与 `wsDeviceUrl / wsViewerUrl`。

#### 实测界面截图
- 桌面端 3D 仿生手主舞台（自然平展姿态）：`m1-live-desktop.png`
- 握拳姿态（大拇指自然位于弯曲四指前方，零穿模）：`m1-pose-fist.png`
- 四指依次对指实测（表皮留 2~4 mm 微缝零穿模）：`m1-pinch-1-index.png`（食指）、`m1-pinch-2-middle.png`（中指）、`m1-pinch-3-ring.png`（无名指）、`m1-pinch-4-pinky.png`（小指）
- 控制面板展开与毫米级对齐的半透明幽灵手目标引导：`m1-drawer-ghost.png`
- 局域网扫码配对二维码弹窗：`m1-pairing-modal.png`
- 手机竖屏 / WebView 紧凑布局（`390×844`）：`m1-mobile-layout.png`

---

## 3. 开发与联调过程中发现并解决的问题

1. **局域网 IP 探测受代理 TUN 网卡干扰**：
   - *现象*：初版仅通过 UDP 探测 `8.8.8.8` 返回了虚拟代理网卡地址 `198.18.0.1`，手机在局域网 Wi-Fi 下无法连接。
   - *修复*：在 `backend/app/api/pairing.py` 中实现 `select_best_lan_ipv4()` 优先级评分，优先选取 RFC 1918 私有局域网段（`192.168.0.0/16` > `10.0.0.0/8` / `172.16.0.0/12`），将 `198.18.0.0/15` 降级为兜底项，并补充单元测试覆盖。
2. **3D 手部建模升级与穿模 / 对指 / 幽灵手对齐精修**：
   - *现象*：纯几何体拼接手部在大拇指虎口形态与精细捏合接触感上不够自然；切换至 W3C WebXR `generic-hand` 蒙皮手模初版后，又发现握拳时拇指与弯曲中指存在轻度穿模、对指指尖略微偏内，以及幽灵手未同步 `palmQuat / wristPos` 与缩放比例导致与实体手错位。
   - *修复*：引入 W3C 官方 MIT 协议轻量化蒙皮模型（`right.glb` 91.8 KB / `left.glb` 92.4 KB），编写 25 关节正向运动学求解器 `webxrHandRig.ts` 并标定拇指 CMC 掌侧抬升与横扫比例（`-0.52 / +0.56`），实测食指对指指尖距离收敛至 **0.4 mm（右手）/ 6.2 mm（左手）**、握拳拇指掌侧净空 **+19.0 mm 零穿模**；将关节球替换为按指径定制的纤细状态指环；并让 `GhostHandOverlay` 严格复用实体手的 `frameRef`、`palmQuat`、`wristPos` 与 `scale=11.5`，实现手腕与手掌毫米级重合。
3. **界面精简与窄屏适配**：
   - *修复*：幽灵手改为纯半透明平滑轮廓且默认关闭；顶栏精简为三段式，调试抽屉改为默认折叠的双标签面板，并修复 `390px` 窄屏顶栏排布与腕部 Z 轴穿插细节。

---

## 4. 红线与工程规范自检

| 检查项 | 状态 | 说明 |
| :--- | :--- | :--- |
| 匿名评审规范 | 通过 | 已对 `protocol/`、`backend/app/`、`web-twin/src/` 执行正则扫描，零出现高校、学院、导师或个人真实姓名 |
| 零硬编码密钥 | 通过 | 所有 LLM 参数均由 `.env` 加载，仓库内仅保留占位 `.env.example` |
| 数据诚实原则 | 通过 | 纯视觉模式下 JSON Schema 与 Pydantic 双重强制 `tension5 === null` 与 `imu === null`；仿真/本地演示模式显著标注 `mock_glove` / `本地演示数据` |
| GPU 与连接资源释放 | 通过 | `HandRig3D` 与 `GhostHandOverlay` 卸载时调用 `dispose()` 释放所有几何体与材质；WebSocket 与定时器在组件卸载时完整清理；空房间自动取消遥测协程并刷盘 |
| 模块化与单函数复杂度 | 通过 | 按职责拆分为 `handKinematics`、`handGeometrySpec`、`handRigResources`、`androidBridge`、`frameSource` 及独立组件，无重复逻辑 |

---

## 5. 本地启动与复现命令

```powershell
# 1. 启动中枢后端（端口 8000）
cd handrehab2027/backend
.\.venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000

# 2. 启动 Web-Twin 前端（端口 5173）
cd handrehab2027/web-twin
npm run dev

# 3. 启动 30Hz 模拟手部数据发包器（连接房间 DEMO）
cd handrehab2027/backend
.\.venv\Scripts\python.exe scripts\mock_hand_sender.py --room DEMO --pattern wave --fps 30
```

在浏览器打开 `http://127.0.0.1:5173/?room=DEMO` 即可查看实时 3D 数字孪生、幽灵手引导、局域网扫码配对与动作过程回放。
