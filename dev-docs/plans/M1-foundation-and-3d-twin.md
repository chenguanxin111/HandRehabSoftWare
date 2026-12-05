# Milestone 1 执行计划：Monorepo 骨架、中枢后端与 15-DOF 3D 数字孪生

- **前置阅读**：[README.md](../README.md)、[01-architecture-and-protocol.md](../01-architecture-and-protocol.md)
- **目标**：在不依赖实体手套和手机硬件的情况下，先打通 `protocol/` + `backend/` + `web-twin/` 骨架，实现“模拟手部数据流 -> WebSocket 房间分发 -> 15 自由度 3D 虚拟手实时渲染、幽灵手引导与动作回放”。

---

## 1. 任务范围与交付目录

开发 Agent 需在 `handrehab2027/` 下新建并完成以下三个目录（**严禁改动 `docs/`、`swcontest_docs/`、`HandRehab_version2026/`**）：

```text
handrehab2027/
├── protocol/
│   ├── schema/
│   │   ├── hand_state_frame.schema.json
│   │   ├── control_command.schema.json
│   │   └── rehab_prescription.schema.json
│   └── samples/
│       └── sample_hand_frame.json
├── backend/
│   ├── pyproject.toml / requirements.txt
│   ├── .env.example
│   ├── app/
│   │   ├── main.py                  # FastAPI 入口、CORS、生命周期
│   │   ├── config.py                # 环境变量与 LLM 配置加载
│   │   ├── db.py                    # SQLite 初始化与连接管理
│   │   ├── models/schemas.py        # Pydantic v2 协议模型（与 protocol 一致）
│   │   ├── ws/room_hub.py           # WebSocket 房间管理器、帧转发、RTT 与带宽统计
│   │   └── api/
│   │       ├── pairing.py           # 局域网 IP 探测与配对二维码载荷
│   │       └── sessions.py          # 会话创建、帧录制缓存、回放导出
│   ├── scripts/
│   │   └── mock_hand_sender.py      # CLI 模拟手部流发包器（30Hz 握拳/张开/波浪/对指）
│   └── tests/
│       ├── test_protocol_models.py
│       └── test_ws_hub.py
└── web-twin/
    ├── package.json
    ├── vite.config.ts               # 支持相对路径 base: "./" 以兼容 Android WebViewAssetLoader
    ├── tsconfig.json
    ├── src/
    │   ├── types/protocol.ts        # TypeScript 协议类型定义
    │   ├── adapters/
    │   │   ├── frameSource.ts       # 统一接入适配器（Bridge 优先 + WebSocket 订阅 + 本地 Mock）
    │   │   └── androidBridge.ts     # window.__HANDREHAB_BRIDGE__ 与 AndroidHost 封装
    │   ├── twin/
    │   │   ├── HandRig3D.tsx        # Three.js / R3F 程序化 15-DOF 仿生骨骼手
    │   │   ├── GhostHandOverlay.tsx # 半透明目标姿势引导手
    │   │   └── handKinematics.ts    # 15-DOF 角度 -> 骨骼欧拉角与左右手镜像映射
    │   ├── components/
    │   │   ├── PairingModal.tsx     # 局域网扫码配对二维码弹窗
    │   │   ├── DebugDrawer.tsx      # 15-DOF 手动滑块 & Mock 预设面板（开发调试用）
    │   │   └── ReplayBar.tsx        # 动作过程回放进度条与倍速控制
    │   └── App.tsx                  # 响应式双布局（手机紧凑视图 / 电脑大屏工作台）
    └── tests/
        └── handKinematics.test.ts
```

---

## 2. 详细技术规格

### 2.1 `protocol/` 跨端契约
- 按 [01-architecture-and-protocol.md](../01-architecture-and-protocol.md) 第 3 节编写严格的 JSON Schema（Draft 2020-12），明确 `angles15` 为 `5×3` 二维数组、`tension5` 允许为 `null`。

### 2.2 `backend/` 中枢服务（Python 3.11+ / FastAPI）
1. **WebSocket 房间转发枢纽（`app/ws/room_hub.py`）**：
   - 维护房间字典 `rooms[roomId] -> { devices: Set[WebSocket], viewers: Set[WebSocket], stats, frameBuffer }`。
   - `/ws/device/{roomId}` 收到 `HandStateFrame` 后：校验基本结构，更新当前会话的内存环形缓冲（用于实时录制落盘，默认按 30Hz 存入 SQLite `session_frames` 表或压缩 JSONL），并零等待扇出广播给同房间的 `/ws/viewer/{roomId}`。
   - 心跳与延迟测量：支持 `{ "cmd": "PING", "clientTs": ... }` 立即原样返回 `PONG`，并在服务端每秒汇总一次 `TelemetryStats`（真实计算 `fps`、`uplinkKbps`、`dropRate`）广播给 Viewer。
2. **局域网配对接口（`GET /api/pairing/info`）**：
   - 自动获取本机局域网 IPv4（避免返回 `127.0.0.1`），生成随机 4 位房间号（如 `ROOM-4821`，支持传入 `?roomId=` 复用），返回标准配对 JSON：
     `{ "roomId": "ROOM-4821", "wsDeviceUrl": "ws://<LAN_IP>:8000/ws/device/ROOM-4821", "wsViewerUrl": "ws://<LAN_IP>:8000/ws/viewer/ROOM-4821" }`。
3. **会话录制与回放（`POST /api/sessions`、`GET /api/sessions/{id}/replay`）**：
   - 支持新建会话并将 WebSocket 收到的帧关联写入 `sessionId`，M1 先实现基础回放接口返回时间序列帧列表，为 M3 五维评估提供原始时序数据。
4. **模拟发包器（`scripts/mock_hand_sender.py`）**：
   - 支持命令行指定 `--room`、`--pattern {fist,wave,pinch}`、`--fps 30`，通过 WebSocket 持续推送符合契约的 `HandStateFrame`（`source: "mock_glove"`）。

### 2.3 `web-twin/` 15-DOF 3D 数字孪生前端
1. **Vite 构建兼容性**：
   - `vite.config.ts` 必须配置 `base: "./"`，确保构建出的 `dist/` 既可直接部署在 Web 服务器，也能无痛打包进 Android `assets/web-twin/` 目录。
2. **程序化 15-DOF 3D 仿生虚拟手（`HandRig3D.tsx`）**：
   - 不使用外部重型 `.glb` 或 Unity，全部通过 Three.js 层级 `Group` 节点构建手掌与 5 根手指（每指 3 节指骨 + 关节球体），总计 **15 个精确屈伸旋转自由度**。
   - 必须支持：
     - **左右手切换**（`handedness: "left" | "right"`），通过手掌根节点镜像或骨骼对称布局正确呈现拇指位置。
     - **平滑插值**：渲染帧（60fps `useFrame`）对 30Hz 到达的 `angles15` 与 `palmQuat` 做阻尼/Slerp 插值，避免卡顿。
     - **单指状态着色**：支持传入每指状态枚举 `["green" | "yellow" | "red"]`，对应关节/指节材质高亮变色。
     - **幽灵手引导（`GhostHandOverlay.tsx`）**：半透明蓝绿色轮廓手，接收目标 `targetAngles15` 展示标准示范动作。
3. **双形态响应式布局**：
   - 窄屏（`< 768px`，手机竖屏/WebView）：3D 孪生主画布占满上部主体，顶部显示简洁数据源诚实角标与延迟状态，底部为精简控制/模式条。
   - 宽屏（`>= 768px`，笔记本/平板大屏）：左侧 3D 数字孪生主舞台，右侧预留评估/智能体/调试抽屉，顶栏一键弹窗显示 **局域网配对二维码**（使用 `qrcode.react` 或同类轻量库）。
4. **Bridge 与 WebSocket 双输入无缝切换**：
   - 当检测到 `window.AndroidHost` 且处于单机模式时，优先消费 `window.__HANDREHAB_BRIDGE__.onHandFrame`；否则自动连接后端 `/ws/viewer/{roomId}`；若均未连接，允许在界面一键开启本地内置 Mock 演示，但界面必须显著标注“本地演示数据”。

---

## 3. 验收标准与验证命令

开发完成后，Coding Agent 需执行以下验证并确保全部通过：

1. **后端测试**：
   ```powershell
   cd handrehab2027/backend
   pytest -v
   ```
   - 覆盖 `HandStateFrame` 校验（含 `tension5: null` 合法、`angles15` 维度错误拦截）、WebSocket 设备推流到 Viewer 广播的集成测试、会话录制与回放读取测试。
2. **前端类型检查、单元测试与构建**：
   ```powershell
   cd handrehab2027/web-twin
   npm run lint
   npm test
   npm run build
   ```
   - 确认 `handKinematics` 角度转弧度、限幅与左右手对称逻辑单测通过；确认 `dist/` 产物所有引用均为相对路径。
3. **端到端联调截图/日志验证**：
   - 启动 `uvicorn app.main:app` + `vite` + `python scripts/mock_hand_sender.py --room DEMO --pattern wave`，确认浏览器 3D 手随波浪动作流畅运动、帧率显示 ~30Hz、停止发包后可使用 ReplayBar 拖动回放刚才的动作。
