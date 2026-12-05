# Milestone 4 执行计划：独立后端服务器、双端直连与云侧 RAG 智能体

- **前置阅读**：[01-architecture-and-protocol.md](../01-architecture-and-protocol.md)、[M3-mobile-games-eval-archive.md](./M3-mobile-games-eval-archive.md)
- **目标**：搭建并完善独立部署的 `backend/` 服务器，使**手机端 App** 与 **电脑端 Web** 直接与后端交互（支持局域网与云服务器地址配置）；打通离线档案上云同步、跨端实时 3D 镜像与回放；将 P05a/P05b 升级为基于本地康复知识库 RAG 与可配置 OpenAI 标准大模型接口（前期测试 `LongCat-2.5`，生产部署 `DeepSeek`，附离线规则兜底）的云侧智能体；最后完成全仓匿名审计与性能压测。

---

## 1. 任务范围与新增/完善模块

### 1.1 `backend/` 独立服务端（扩展 M1 骨架）
```text
backend/
├── Dockerfile                       # 独立服务端容器化部署配置（一键起服）
├── knowledge/                       # 结构化本地手部康复知识库
│   ├── kb_assessment_scales.json    # FMA-UE / Brunnstrom / ARAT 动作评估规范
│   ├── kb_training_protocols.json   # 五指伸展 / 拇指对指 / 抓握游戏分级方案与安全阈值
│   ├── kb_tcm_relaxation.json       # 中医手部穴位放松（合谷、劳宫等）与晨僵温水热敷指南
│   └── kb_safety_guardrails.json    # 疼痛/痉挛停止边界与非医疗诊断安全规则
├── app/
│   ├── evaluator/
│   │   ├── __init__.py
│   │   └── five_dim.py              # Python/NumPy 五维生物力学复核引擎（与端侧 TS 口径一致）
│   ├── agent/
│   │   ├── __init__.py
│   │   ├── retriever.py             # 轻量混合检索（BM25 / 字符n-gram + 标签过滤）
│   │   ├── llm_client.py            # 官方 OpenAI SDK 异步客户端（LongCat-2.5 / DeepSeek 可配置）
│   │   ├── prescription_engine.py   # RAG + LLM 结构化处方生成 + 安全护栏 + 离线规则兜底
│   │   └── coach_service.py         # /api/agent/chat 对话陪伴与知识卡片返回
│   └── api/
│       ├── baseline.py              # /api/baseline 上传与查询
│       ├── sessions.py              # 扩展 POST /api/sessions/sync（离线档案批量上云）
│       └── agent.py                 # /api/agent/prescribe, /confirm, /chat
├── scripts/
│   ├── benchmark_ws.py              # 30Hz 推流延迟 / 带宽 / 丢包压测并生成报告表
│   └── audit_anonymity.py           # 匿名规范与密钥防泄露全仓扫描脚本
└── tests/
    ├── test_five_dim_evaluator.py
    ├── test_sessions_sync.py
    ├── test_rag_retriever.py
    └── test_prescription_engine.py
```

### 1.2 `android-app/` & `web-twin/` 云端直连升级
- **`android-app/` 新增**：
  - `data/sync/WsSyncClient.kt`：OkHttp3 WebSocket 实时推流与心跳测量。
  - `data/sync/CloudRestClient.kt`：Retrofit/OkHttp 直连后端 REST 接口。
  - 设置面板支持配置/扫码填入 `SERVER_URL`（如局域网 `http://192.168.x.x:8000` 或云服务器域名）与开关“云端同步/大屏投屏”。
- **`web-twin/` 升级**：
  - `src/services/backendClient.ts`：统一管理 `SERVER_URL`（支持自动将本地 `syncStatus: "local_only"` 会话通过 `POST /api/sessions/sync` 上传后端；P05a/P05b 在联网可用时自动切换为 **`在线`** 状态并调用云侧 RAG 智能体）。
  - 可选桌面浏览器宽屏适配：在 PC 浏览器打开后端托管或独立部署的 `web-twin` 时，直接读取后端云端档案与订阅 `/ws/viewer/{roomId}`，实现手机采集 + 电脑大屏实时同步查看与回放（仍保持界面清爽）。

---

## 2. 详细技术规范

### 2.1 手机与电脑统一对接独立后端（`SERVER_URL` 可配置）
1. **服务部署**：`backend` 支持本地 Uvicorn 一键运行或通过 `Dockerfile` 部署到云服务器，静态托管或配合 `web-twin` 服务。
2. **离线 -> 云端无缝衔接**：
   - 手机 App 即使此前处于 M2/M3 纯离线状态，一旦连上后端服务器，自动检测本地 `IndexedDB` 中 `syncStatus === "local_only"` 的评估报告与动作帧，调用 `POST /api/sessions/sync` 批量同步到后端 SQLite，并将本地状态更新为 `"synced"`。
   - 若后端暂时不可达，手机端**自动无感退回 M3 本地离线模式**，绝不卡死用户。
3. **跨端实时镜像**：手机连接 `/ws/device/{roomId}` 推流 30Hz `HandStateFrame`，电脑浏览器打开 `web-twin/?room=<roomId>` 订阅 `/ws/viewer/{roomId}`，大屏即可实时同帧渲染手部状态并在练习后拉取云端回放。

### 2.2 本地康复知识库 RAG + OpenAI 标准接口智能体
1. **检索增强（`retriever.py`）**：
   - 依据用户当前 `weakestFinger`、五维短板维度、主观疲劳度或提问关键词，按标签与 BM25 混合检索返回 Top-3 知识条目（含 `docId`、`title`、`snippet`）。
2. **可配置 OpenAI 标准客户端（`llm_client.py`）**：
   - 使用官方 `openai` Python SDK（`AsyncOpenAI(api_key=..., base_url=..., timeout=...)`）。
   - 完全通过 `backend/.env` 配置切换：
     - **前期测试预设**：`LLM_BASE_URL=https://api.longcat.chat/openai/v1`，`LLM_MODEL=LongCat-2.5`
     - **稳定部署预设**：`LLM_BASE_URL=https://api.deepseek.com/v1`，`LLM_MODEL=deepseek-chat`
   - **严禁硬编码真实 API Key**。
3. **结构化处方与安全护栏（`prescription_engine.py`）**：
   - 严格解析 LLM 输出为 `RehabPrescription` JSON；若超时、无 Key 或 JSON 非法，自动降级至 `OfflineRulePrescriptionEngine`（`generatedBy: "offline_rules"`）。
   - `PrescriptionSafetyGuard` 校验：`targetFlexionDeg ∈ [20.0, 90.0]`；若 `fatigue >= 4`，强制将 `difficulty = 1`、缩短单次时长并优先推送热敷/穴位舒缓建议。
4. **P05a / P05b 闭环交互（保持界面清爽）**：
   - P05a 聊天流中的 **“4周个性化康复方案”** 卡片与 **“晨僵缓解与热敷指南”** 卡片均由真实 RAG + LLM/兜底结果动态填充；点击“查看详情”进入 P05b，用户点击 **“采纳并同步至首页”** 后更新 P01 今日方案与 P02/P03 目标参数（如目标弯曲角度 `65°`、重点手指）。

### 2.3 匿名与性能测试自动化工具
1. **`audit_anonymity.py`**：扫描 `handrehab2027/` 全仓源码、配置、文档（排除构建缓存），检测学校名、学院名、成员/导师真实姓名以及硬编码 `sk-` 密钥，零残留方可通过。
2. **`benchmark_ws.py`**：模拟 30Hz 推流，实测并输出 Markdown 格式的性能指标表（平均/P95 RTT、实际 FPS、上行/下行带宽 KB/s、丢包率），用于填报大赛测试文档。

---

## 3. 验收标准与验证命令

1. **后端全量单元测试与集成测试**：
   ```powershell
   cd handrehab2027/backend
   pytest -v
   ```
   - 须覆盖：`test_sessions_sync.py`（离线记录批量上云与幂等防重）、`test_five_dim_evaluator.py`（NumPy 五维复核引擎）、`test_rag_retriever.py`（热敷指南/弱指训练检索命中）、`test_prescription_engine.py`（合法 JSON 解析、乱码/超时自动降级、`fatigue >= 4` 强制安全降档；含可选 `@pytest.mark.live_llm` 用例验证 `LongCat-2.5` 接口连通性）。
2. **全仓匿名与密钥审计**：
   ```powershell
   python handrehab2027/backend/scripts/audit_anonymity.py
   ```
   - 退出码必须为 `0`。
3. **性能基准测试**：
   ```powershell
   python handrehab2027/backend/scripts/benchmark_ws.py --duration 15
   ```
   - 确认 30Hz 下局域网 P95 RTT `< 50ms`，单路上行带宽 `< 35 KB/s`。
4. **双端完整闭环联调**：
   - 启动独立 `backend` 服务器，打包最新 `web-twin` 并构建 `android-app` Debug APK。
   - 验证：**手机离线训练积累 1 条记录 -> 连上后端自动同步上云 -> 手机后置拍手实时同步电脑 Web 大屏 -> 手机/电脑在 P05a 向 AI 助手提问“早上起来手指有点僵硬怎么办”获得 RAG 回答与热敷指南卡片 -> 在 P05b 采纳新方案并刷新 P01 今日训练目标**。
