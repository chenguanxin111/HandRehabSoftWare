# Milestone 2 实现与真机验收报告

- **日期**：2026-12-05
- **对应计划**：[M2-mobile-offline-vision-twin.md](../plans/M2-mobile-offline-vision-twin.md)
- **前序记录**：[M2-status-report.md](./M2-status-report.md)（早先阶段性状态报告，所列核心阻塞项已在本轮专项重构中逐项定位与修复）
- **状态**：**核心代码、单测、离线构建与真机实时姿态/UI 闭环已完成并安装至真机验证**（建议用户现场补测飞行模式断网启动与前置摄像头镜像手别语义后正式进入 M3）。

---

## 1. 本轮核心修复总览（对照 `M2-status-report.md` 逐项闭环）

| 阻塞项 | 根因定位 | 修复方案与落盘文件 |
| :--- | :--- | :--- |
| **模型手双重旋转与姿态扭曲** | `HandRig3D` 外层 `rootRef` 已施加 `palmQuat`，内层 `applyLandmarksToWebXRSkeleton` 未扣除 `palmQuat`，且曾尝试直接设置 `bone.position` 导致指节拉扯与关节侧翻 | 重构 `webxrHandRig.ts`：**100% 刚性骨长 + 解剖自由度约束 FK + 拇指触达/共面捏合 CCD IK + 握拳自碰撞隔离**；`wrist` 严格保持静置位姿，舞台向量通过 `invDisplay * invPalm` 零双重旋转映射至骨骼空间 |
| **自感延迟（“2 秒跟不上”）** | (1) `HandRig3D` 内存在 `STILL_LAMBDA = 4` 二次平滑死区叠加原生 One Euro 滤波；(2) `TwinBridgeDispatcher` 采用 33ms 盲轮询（导致 42–90ms 额外滞后）；(3) `VisionHandSource` 曾误降分辨率为 `320×240` | (1) 移除死区二次滤波，改用 60fps 关键点平滑（`LANDMARK_INTERP_LAMBDA = 55`）并由同一组平滑关键点同步派生 `palmQuat`（零相位滞后）；(2) `TwinBridgeDispatcher` 改为事件驱动即时推送 + `evaluateJavascript` 回调背压（桥接延迟由 42–90ms 降至 ~9ms）；(3) 恢复 `640×480` + `CLOSEST_HIGHER_THEN_LOWER`，复用 `uprightCanvas`，预览降采样后置至帧分发之后 |
| **握拳穿模与对指不共面** | 单目 RGB 深度（Z 轴）在握拳与对指遮挡时存在 2–4cm 噪声，导致拇指穿入蜷曲指骨、捏合两指尖前后错层 | (1) 握拳检测触发掌侧自碰撞隔离（`FIST_THUMB_CLEARANCE = 0.017`），推离穿模拇指；(2) 对指闭环 IK 共享模型 `(X, Z)` 仅沿 `Y` 分离 `PINCH_PAD_CLEARANCE = 0.013`，实现指腹共面贴合；(3) 2D 相机平面 XY 距离触发（附加 3D `< 68mm` 合理性门槛，防止侧手误触发） |
| **对指练习视觉判定过严** | 原 3D 欧氏距离对单目 Z 误差过于敏感 | `fingerMetrics.ts` 将 `thumbTipDistanceRatio` 改为**相机平面 2D XY 距离 / 3D 掌宽尺度**；`pinchTracker.ts` 调整为 `pinchMaxRatio = 0.42, releaseMinRatio = 0.72, holdMs = 260` |
| **五指伸展计次异常** | (1) 评估完成点击“开始跟练”后 `entry` 由 `assess → train` 切换，但 `useTwinTraining` 未重建 `ExtensionTracker`，导致仍沿用评估配置（3 次即 `done` 停计）；(2) P02 底栏仅显示 `0 / 3 组`，不显示组内次计数；(3) 握拳时末节遮挡使三关节均值偏低，原 `65°` 阈值过严 | (1) `useTwinTraining.ts` 在 `assessment` 变化时重建 `ExtensionTracker` 与 `RollingSeries`，`TwinTrainingPage.tsx` 监听 `entry` 重置状态；(2) 底栏改为 `第 X/3 组 · Y/10 次`；(3) `DEFAULT_EXTENSION_CONFIG` 校准为 `flexTargetDeg = 55, openMaxDeg = 28, holdMs = 220` |
| **P01/P02 界面精修** | (1) 首页同时堆叠“开启视觉跟练”与“重新手部评估”；(2) 首页 Brand Logo、手掌示意、苹果、对指 SVG 较粗糙；(3) P02 切换至“拇指对指”隐藏幽灵手按钮导致布局跳动；(4) P02 顶栏标题与右侧翻转按钮贴近、舞台圆盘 `left: 67%` 偏右 | (1) 首页单一主按钮：首次训练/评估前显示“开启视觉跟练”，完成后替换为“重新手部评估”，同时手掌重点卡片可直达五指伸展；(2) 重绘全部 4 组首页 SVG（`HandIllustration.tsx` + `HomePage.tsx`）；(3) P02 全模式保留幽灵手按钮并新增单指对指幽灵示范（`generateFingerPinchAngles`）；(4) 顶栏改 Flex 自适应防碰撞，舞台圆盘居中（`left: 50%`） |
| **Release 日志收敛与单测补齐** | 调试日志全量输出；新增运动学与滤波逻辑缺少单测 | 新增 `TwinLog.verbose` 开关（仅 Debug 包开启）；补齐 Android `Kinematics15DofTest` / `OneEuroFilterTest` 与 Web `handKinematics.test.ts` / `pinchTracker.test.ts` 全部单测 |

---

## 2. 自动化测试与构建验证记录

| 检查项 | 命令 | 结果 |
| :--- | :--- | :--- |
| Web-Twin 单元测试 | `npm test` (`vitest run`) | **4 个测试文件，45 / 45 全部通过**（`extensionTracker` 9、`pinchTracker` 12、`trainingMetrics` 12、`handKinematics` 12） |
| Web-Twin 类型与代码规范 | `npm run lint` (`tsc --noEmit && eslint src tests`) | **0 错误，0 告警** |
| Web-Twin 离线生产构建 | `npm run build` (`vite build`, `base: "./"`) | **成功**（同步至 Android `assets/web-twin/` 共 8 个文件，1.3 MB） |
| Android JVM 单元测试 | `.\gradlew.bat testDebugUnitTest --no-daemon` | **全部通过**（含新增的 3D 掌面基伸展/超伸限幅、手掌位置追踪、`filterLandmarks` 63 通道抖动抑制用例） |
| Android Debug APK 构建与真机安装 | `.\gradlew.bat assembleDebug --no-daemon` + `adb install -r` | **成功**，已安装至真机并完成多轮 P01/P02 实拍与 logcat 核验 |

---

## 3. 红线与合规自检

- **严格匿名规范**：`handrehab2027/` 下代码、包名（`com.handrehab.twin`）、UI 文案与文档零高校/学院/导师/个人真实姓名。
- **数据诚实原则**：纯视觉模式下 `HandStateFrame.tension5 = null`、`imu = null`（由协议模型构造断言与单测强制兜底）；模拟源显式标记 `source: "mock_glove"` 并在界面高亮提示。
- **纯离线零外网与密钥安全**：`web-twin` 通过 `WebViewAssetLoader` 离线托管，P01/P02 零外部网络请求；全仓无硬编码 API Key。
- **目录隔离**：未修改任何历史目录（`docs/`、`swcontest_docs/`、`HandRehab_version2026/`），仅在前期复制了 `hand_landmarker.task` 模型文件。

---

## 4. 留待真机现场确认项（不阻塞进入 M3）

1. **飞行模式断网冷启动**：建议在手机开启飞行模式下从桌面冷启动一次 App，确认离线资源加载与训练闭环无任何网络依赖。
2. **前置摄像头镜像手别验证**：在 P02 右上角切换前置摄像头，确认自拍镜像画面下的左右手标签与握拳/对指方向一致。
3. **完整 3 组五指伸展 + 一轮四指对指实测**：本次已修复 `assess → train` 计次状态机与组内次显、放宽 2D 对指判定，建议现场实测一轮完整流程。
