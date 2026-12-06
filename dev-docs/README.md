# AI 绕指柔（HandRehab2027）开发文档中心

> 本文档目录为 **HandRehab2027** 软件系统的唯一权威设计基线，用于指导开发 Agent 按里程碑落地代码，并记录后续代码审阅（Code Review）与验收结论。

---

## 1. 文档驱动协作流程

本项目采用 **“架构规划与审阅（Architect / Reviewer）— 开发实现（Coding Agent）”** 分离协作模式，并遵循 **“先手机单机离线闭环，后独立后端服务化与双端互联”** 的演进路线：

1. **架构与审阅端（本目录维护方）**：
   - 维护全局架构、数据契约（[01-architecture-and-protocol.md](./01-architecture-and-protocol.md)）与分阶段执行计划（`plans/M1~M4`）。
   - 不直接编写业务源码；在需要审阅的里程碑开发完成后，依据 [reviews/README.md](./reviews/README.md) 的标准对代码进行审阅，并将结果沉淀至 `reviews/M*-review.md`。
2. **开发实现端（Coding Agent）**：
   - 严格按照对应里程碑计划（`plans/M*.md`）与全局协议实现模块代码与单元测试。
   - **禁止擅自修改全局协议字段名或打破硬件抽象边界**；若发现协议或计划存在阻塞性冲突，必须先提出变更说明，由文档侧更新后继续。
   - 每次交付前须自跑对应里程碑规定的全部测试与构建命令，并附带真实运行指标。

---

## 2. 规划中的 Monorepo 目录结构

所有新增代码与文档均位于 `handrehab2027/` 目录下（不修改同级的历史参考工程或赛题资料）：

```text
handrehab2027/
├── dev-docs/                              # 开发文档与代码审阅中心（本目录）
│   ├── README.md                          # 总览、协同流程、红线与里程碑看板
│   ├── 01-architecture-and-protocol.md    # 系统架构、UI视觉映射、15-DOF协议、Bridge/API、LLM配置
│   ├── plans/
│   │   ├── M1-foundation-and-3d-twin.md
│   │   ├── M2-mobile-offline-vision-twin.md
│   │   ├── M3-mobile-games-eval-archive.md
│   │   ├── M4-backend-server-dual-sync-agent.md
│   │   └── M5-voice-companion-and-cloud-binding.md
│   ├── report/                            # 阶段实现报告与实测截图
│   └── reviews/
│       └── README.md                      # 审阅流程与标准清单（后续生成 M*-review.md）
├── protocol/                              # 跨端共享数据契约（JSON Schema 与样例帧）
│   └── schema/
├── backend/                               # Python FastAPI 独立后端（五维复核、云端档案、WS房间、RAG智能体）
├── web-twin/                              # React + TypeScript + Three.js 共享 3D 数字孪生、UI 与小游戏
├── android-app/                           # Android Kotlin + Jetpack Compose + CameraX + MediaPipe 端侧 App
└── scripts/                               # 跨端打包与辅助脚本（如 sync_web_to_android.ps1）
```

---

## 3. 全局工程与竞赛红线（所有 Agent 必须遵守）

1. **严格匿名评审规范**：
   - 代码、注释、包名、界面文案、示例数据、文档及提交脚本中，**严禁出现任何高校名称、学院名称、指导教师姓名或团队成员真实姓名**。
   - 包名、品牌与标识统一使用中性名称（如 `com.handrehab.twin`、`HandRehab2027`、`AI 绕指柔`、`团队`、`开发者`）。
2. **数据诚实与可解释原则**：
   - 无实体绳驱手套接入的纯视觉模式下，`HandStateFrame.tension5` 与 `imu` 必须明确置为 `null`（或在模拟演示模式下显式标注 `source: "mock_glove"`），**严禁伪造传感器数值**。
   - 五维康复评分必须由可追溯的生物力学公式确定性计算并附带量化证据（`evidence[]`），严禁由大模型凭空捏造分数。
   - 界面与评估报告中须标注数据来源、采样频率与缺失通道说明（主界面以简洁标签呈现，详细说明收纳于 `ⓘ` 弹窗）。
3. **UI 清爽美学红线（严禁小字堆砌）**：
   - 严格对齐 `docs/UIdesign/` 下的 7 张设计稿（`390×844` 竖屏移动优先、医疗主蓝 `#1E6BFF` + 深色沉浸舞台 `#0F172A`）。
   - **主页面保持大呼吸感与清爽视觉**：禁止在主卡片、舞台角落堆砌大段免责声明、调试参数或密集小字；每张卡片核心信息不超过 2~3 行，突出大号核心数值与单行引导语。
   - 非医疗免责声明、通道诚实详情、技术遥测 HUD 等次要信息统一收纳至右上角 `ⓘ` 详情弹窗或默认折叠的设置抽屉中。
   - 训练分类边界清晰：**五指伸展**、**拇指对指捏合**属于 **P02 数字孪生训练与评估**；**抓取苹果**属于 **P03 趣味游戏训练**。
4. **用户可控与安全边界**：
   - 智能体或离线规则生成的训练处方必须以结构化卡片呈现，用户拥有完整的**确认、降级调参、跳过与关闭语音/推送提醒**的控制权。
   - 所有训练建议均须在安全角度与时长约束内生成，情绪与强度自适应须结合用户主动提交的疲劳/心情反馈校准。
5. **软件架构与硬件解耦**：
   - Android 端默认采用**后置摄像头**采集（屏幕正面朝向用户，同时支持一键切换前置），在端侧完成 MediaPipe `worldLandmarks` 提取、15 自由度（15-DOF）3D 角度解算与 One Euro Filter 平滑。
   - M2–M3 阶段优先通过本地 `WebViewAssetLoader` 加载 `web-twin` 离线静态资源跑通纯单机手机端闭环（**不引入 Unity，暂不依赖云端和外部大模型 API**，性能优化留待后期专项迭代）。
   - 采集层通过 `HandDataSource` 抽象接口隔离，后续队友完成 ESP32 BLE 5.0 绳驱手套后，可直接替换或融合 `VisionHandSource`，下游 3D 孪生、练习/游戏、五维评估与智能体无需改动。
6. **自研与开源边界清晰 & AI 代码评测友好**：
   - 代码须模块化、类型安全、职责单一、注释清晰，避免巨型函数与重复逻辑。
   - M4 云侧模型调用统一使用可配置的 OpenAI 标准接口（`.env` 管理密钥，测试默认 `LongCat-2.5`，生产切换 `DeepSeek`），并内置离线规则降级兜底，禁止在仓库中硬编码任何 API Key。
   - 明确区分开源复用的基础设施（MediaPipe、Three.js、W3C WebXR 手模、FastAPI 等）与团队自研部分（15-DOF 3D 运动学解算、自适应滤波器、五维生物力学评价算法、结构化康复知识库/RAG 处方闭环、孪生交互训练逻辑）。

---

## 4. 里程碑进度看板

| 里程碑 | 核心目标 | 计划文档 | 状态 | 审阅报告 |
| :--- | :--- | :--- | :--- | :--- |
| **M1** | Monorepo 骨架、Protocol Schema、W3C 15-DOF 3D 蒙皮手模与运动学引擎、基础后端骨架 | [M1-foundation-and-3d-twin.md](./plans/M1-foundation-and-3d-twin.md) | 已完成（暂免审阅） | 详见 [M1实现报告](./report/M1-implementation-report.md) |
| **M2** | **手机纯单机视觉与数字孪生核心**：Android 后置视觉采集 + WebView 离线托管 + P01 首页 + P02 数字孪生实时姿态与训练（五指伸展、拇指对指捏合），零后端零外网 | [M2-mobile-offline-vision-twin.md](./plans/M2-mobile-offline-vision-twin.md) | **已完成核心交付（已装真机待现场终验）**（3D 刚性解剖驱动/共面捏合/防穿模、低延迟桥接、2D 对指放宽、五指伸展计次、P01 SVG 重绘与 P02 布局修复均已通过单测与真机构建） | 详见 [M2 实现与真机验收报告](./report/M2-implementation-report.md)（历史过程见 [M2 阶段性状态报告](./report/M2-status-report.md)） |
| **M3** | **离线游戏闭环、端侧五维结算与本地档案**：P03 抓取苹果游戏 + 端侧 TS 五维评估 + P04 结算报告 + P06 本地档案与 3D 回放 + P05a/P05b 离线基础版界面 | [M3-mobile-games-eval-archive.md](./plans/M3-mobile-games-eval-archive.md) | **已完成纯单机闭环交付（已装真机）**（P03 2D 运动学小手抓苹果、端侧五维评估、P04 雷达结算、P06 本地档案与 IndexedDB 3D 回放、P05a/P05b 离线方案采纳均已通过单测与真机构建） | 详见 [M3 实现与真机验证报告](./report/M3-implementation-report.md) |
| **M4** | **独立后端服务器、双端直连与云侧 RAG 智能体**：后端服务化部署（手机与电脑直连）、云端档案同步与大屏镜像、RAG + 可配置 OpenAI 接口（LongCat-2.5 / DeepSeek）、匿名与性能审计 | [M4-backend-server-dual-sync-agent.md](./plans/M4-backend-server-dual-sync-agent.md) | **核心能力与云端部署已完成**（16 篇知识库 RAG、LongCat-2.5/DeepSeek 兼容接口、P05a/P05b 适老化重构均已实现，独立后端通过 Nginx 反代上线于 `http://134.175.40.66/handrehab`，内部绑定 `127.0.0.1:8090` 完全隔离） | 详见 [M4 交接与语音规划](./report/M4-handoff-cloud-agent-and-voice-plan.md) 与 [部署文档](./report/M4-server-deployment-guide.md) |
| **M5** | **云服务器 IP 绑定、全品牌语音底座与 P02 实时 AI 语音陪伴**：默认直连 `134.175.40.66/handrehab`、Android `AudioRecord` + 百炼 ASR/TTS + OPPO 兼容兜底、P02 实时动作教练与半双工语音互动 | [M5-voice-companion-and-cloud-binding.md](./plans/M5-voice-companion-and-cloud-binding.md) | **下一步待开发** | 待 M5 完成后生成 |
