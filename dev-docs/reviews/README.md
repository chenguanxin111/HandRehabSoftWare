# 代码审阅（Code Review）规范与记录中心

本目录用于存放各里程碑完成后的代码审阅报告（`M*-review.md`），确保代码质量、视觉一致性与工程规范符合**第二十届全国大学生软件创新大赛**的复赛/决赛 AI 辅助代码评测要求。

---

## 1. 审阅记录索引

| 里程碑 | 对应计划 | 审阅报告 | 审阅结论 | 阻塞项数 |
| :--- | :--- | :--- | :--- | :--- |
| **M1** | [M1-foundation-and-3d-twin.md](../plans/M1-foundation-and-3d-twin.md) | 见 [M1实现报告](../report/M1-implementation-report.md) | 已完成（用户确认暂免审阅） | - |
| **M2** | [M2-mobile-offline-vision-twin.md](../plans/M2-mobile-offline-vision-twin.md) | `M2-review.md`（待生成） | 待审阅 | - |
| **M3** | [M3-mobile-games-eval-archive.md](../plans/M3-mobile-games-eval-archive.md) | `M3-review.md`（待生成） | 待审阅 | - |
| **M4** | [M4-backend-server-dual-sync-agent.md](../plans/M4-backend-server-dual-sync-agent.md) | `M4-review.md`（待生成） | 已完成核心交付与云端部署 | - |
| **M5** | [M5-voice-companion-and-cloud-binding.md](../plans/M5-voice-companion-and-cloud-binding.md) | `M5-review.md`（待生成） | 待审阅 | - |

---

## 2. 审阅工作流

1. 开发 Agent 完成某一里程碑代码及自测后，向用户提交交付说明（包含变更文件清单与测试命令输出）。
2. 审阅端（本端）阅读新增/变更源码并核对测试与构建结果，严格按照下方《标准审阅检查清单》逐项核验。
3. 审阅端将问题清单与整改意见写入 `reviews/M*-review.md`：
   - **Blocker（阻塞）**：破坏协议契约、存在匿名泄露/硬编码密钥、算法明显错误、构建或核心单测失败、主界面堆砌大段小字破坏可用性——**必须修复后才能进入下一里程碑**。
   - **Major（重要）**：性能隐患、资源未释放（如 CameraX `ImageProxy` 泄漏）、边界异常未处理、硬件抽象被绕过、混淆“数字孪生训练”与“游戏训练”边界——**需在本里程碑收尾前修复**。
   - **Minor（建议）**：代码重复、注释/文档字符串缺失、命名规范优化——可一并优化或记录跟踪。

---

## 3. 标准代码审阅检查清单（面向大赛评分标准）

每份 `M*-review.md` 均按以下 8 个维度出具结论：

### 3.1 架构与模块化（对应大赛“架构设计 / 程序复杂度”）
- [ ] 是否严格遵守目录职责划分（`protocol/`、`backend/`、`web-twin/`、`android-app/`）？
- [ ] `android-app` 业务层是否严格只依赖 `HandDataSource` 抽象，未与 CameraX/MediaPipe 硬耦合？
- [ ] M2–M3 阶段是否真正做到零云端依赖、纯单机离线闭环？M4 是否正确实现独立后端与双端直连？
- [ ] 是否存在超过 100 行的巨型函数或重复逻辑，是否保持单文件/单函数职责清晰？

### 3.2 UI 清爽美学与交互边界
- [ ] 是否忠实还原 `docs/UIdesign/`（P01–P06）的色彩、卡片呼吸感与大字号核心指标？
- [ ] 主界面是否**避免堆砌过多小字**（免责声明、通道诚实详情、调试 HUD 是否收纳至 `ⓘ` 弹窗或折叠设置）？
- [ ] 训练分类边界是否清晰：**五指伸展**、**拇指对指捏合**归属 P02 数字孪生训练；**抓取苹果**归属 P03 趣味游戏？

### 3.3 协议与接口一致性
- [ ] `HandStateFrame`、`ControlCommand`、`FiveDimAssessment`、`RehabPrescription` 字段名、类型与单位（角度为度、15-DOF 为 `5×3`）是否与 [01-architecture-and-protocol.md](../01-architecture-and-protocol.md) 完全一致？
- [ ] Android WebView JS Bridge（`__HANDREHAB_BRIDGE__` / `AndroidHost`）是否做到非采集页面自动休眠摄像头？

### 3.4 算法准确性与技术深度
- [ ] （M2）是否使用 `worldLandmarks` 计算 3D 向量角？是否修复了 YUV->JPEG 压缩瓶颈与重复初始化？后置是否默认且仅前置做镜像？
- [ ] （M3）端侧 TS 五维生物力学评估是否完全基于真实时序帧确定性计算并输出可解释 `evidence[]`？
- [ ] （M4）LLM 调用是否采用可配置 OpenAI 标准接口（支持 `LongCat-2.5` / `DeepSeek` 切换）且具备安全护栏与离线规则兜底？
- [ ] （M5）语音底座是否采用通用 `AudioRecord` + 云端 ASR/TTS + OPPO ColorOS `<queries>` TTS 兼容兜底，且 P02 语音互动具备严格半双工防回声与端侧瞬时安全指令？
- [ ] （M5）云服务器更新是否严格隔离在 `/opt/handrehab` 与 `127.0.0.1:8090`（经 Nginx `/handrehab/` 转发），未影响同机其他既有服务与路由？

### 3.5 性能、延迟与资源安全
- [ ] CameraX `ImageProxy`、WebSocket 连接、SQLite/IndexedDB 会话、Three.js 几何体与材质是否在组件卸载时正确释放？
- [ ] Android 端到 WebView 注入及 M4 WebSocket 推流是否做了节流（30Hz）与异常断线保护？

### 3.6 数据诚实与用户自主权
- [ ] 无手套状态下 `tension5` 与 `imu` 是否严格为 `null`，UI 是否以简洁胶囊标示数据源状态？
- [ ] 方案采纳、语音纠错与提醒是否可由用户确认、调参或关闭？

### 3.7 匿名合规与密钥安全（一票否决项）
- [ ] 全仓代码、注释、配置、UI 文案中是否**零出现**学校名称、学院名称、指导教师或成员真实姓名？
- [ ] 是否**零硬编码**任何 API Key 或生产敏感凭证？

### 3.8 测试覆盖与可追溯性
- [ ] 对应里程碑规定的单测、集成测试、Lint 与 Build 是否全部在最新代码上实测通过？

---

## 4. `M*-review.md` 输出模板

```markdown
# Milestone X 代码审阅报告

- **审阅范围**：<提交的模块/目录>
- **审阅结论**：PASS / CONDITIONAL_PASS / BLOCKED
- **验证命令与实测结果**：<逐条列出实际执行的命令与通过情况>

## 问题清单
| 级别 | 文件路径与行号 | 问题描述 | 修改建议 |
| :--- | :--- | :--- | :--- |
| Blocker / Major / Minor | `path/to/file#Lx` | ... | ... |

## 亮点与竞赛文档可复用素材
- ...
```
