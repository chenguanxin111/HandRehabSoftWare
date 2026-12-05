# Milestone 2 执行计划：手机纯单机视觉识别与数字孪生核心（零后端 / 零外网）

- **前置阅读**：[README.md](../README.md)、[01-architecture-and-protocol.md](../01-architecture-and-protocol.md)、[M1实现报告](../report/M1-implementation-report.md)
- **参考设计稿**：`docs/UIdesign/AI绕指柔_P01_康复首页.svg`、`docs/UIdesign/AI绕指柔_P02_数字孪生评估.svg`
- **目标**：构建干净、匿名合规的手机端 `android-app/`，修复并升级视觉识别管线（后置默认 + CameraX RGBA 零压缩 + `worldLandmarks` 15-DOF 3D 解算 + One Euro Filter），通过本地离线 `WebViewAssetLoader` 承载 `web-twin/`，在真机上落地清爽美观的 **P01 康复首页** 与 **P02 数字孪生实时评估/训练**（实时展示手部姿态，并跑通 **五指伸展**、**拇指对指捏合** 两项数字孪生核心训练）。**本阶段完全不连接云端或外部大模型 API。**

---

## 1. 对历史视觉代码的迁移与强制修复清单

参考旧仓库 `../../HandRehab_version2026/HandRehab/`，**仅复制 `app/src/main/assets/hand_landmarker.task` 模型文件，严禁复制旧业务 UI、云端代码或任何校名/个人姓名信息**。必须完成以下 5 项修复与升级：

1. **匿名全新工程**：新建 `handrehab2027/android-app/`，使用中性包名 `com.handrehab.twin`（minSdk 26，targetSdk 35，Kotlin + Jetpack Compose + CameraX + MediaPipe `tasks-vision`）。
2. **修复 YUV -> JPEG 压缩瓶颈**：废弃旧版 `imageToBitmap` 每帧压 JPEG 再解码的做法，改用 `ImageAnalysis.Builder().setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)` 直接拷贝至可复用 `Bitmap`，处理完旋转矩阵后立即 `imageProxy.close()`。
3. **修复重复初始化 Bug**：确保 `HandLandmarker` 只初始化一次，并随 `setCaptureActive(active)` 正确启停与释放，不在首页等静态页空转耗电。
4. **默认后置摄像头 + 正确镜像规则**：
   - 默认绑定 `CameraSelector.DEFAULT_BACK_CAMERA`（用户将手机架在桌上，后置拍手、屏幕正对自己看数字孪生）。
   - 支持界面一键切换前置摄像头；**仅当 `isFrontCamera == true` 时对画面水平翻转**，后置摄像头不做水平镜像。
5. **从 2D 关键点升级为 3D `worldLandmarks` + 左右手识别**：
   - 使用 `result.worldLandmarks()`（以米为单位的真 3D 骨骼坐标）和 `result.handedness()`，解决手部倾斜俯仰时 2D 投影角度失真问题。

---

## 2. Android 端侧架构与核心算法（`android-app/`）

```text
android-app/app/src/main/
├── assets/
│   ├── hand_landmarker.task                  # 从旧版复用
│   └── web-twin/                             # 由 scripts/sync_web_to_android.ps1 自动拷贝的离线产物
└── java/com/handrehab/twin/
    ├── data/
    │   ├── source/
    │   │   ├── HandDataSource.kt             # 统一采集抽象接口（Flow<HandStateFrame>）
    │   │   ├── VisionHandSource.kt           # CameraX RGBA + MediaPipe 3D 实现（后置默认/前置可切）
    │   │   ├── MockGloveHandSource.kt        # 仿真手套测试源（显式标注 mock_glove）
    │   │   └── BleGloveHandSource.kt         # ESP32 BLE 5.0 预留接口桩（无硬件时返回未连接提示）
    │   └── kinematics/
    │       ├── Kinematics15Dof.kt            # 21点 worldLandmarks -> angles15[5][3] + palmQuat + wristPos
    │       └── OneEuroFilter.kt              # 15通道角度 + 4维四元数低延迟自适应滤波器
    ├── domain/protocol/
    │   └── HandFrameModels.kt                # 与 protocol/schema 完全一致的数据结构（tension5=null）
    └── ui/
        └── MainActivity.kt                   # Compose 单页宿主（全屏 WebViewAssetLoader + 可折叠 PiP 预览）
```

### 2.1 `Kinematics15Dof.kt` 3D 屈伸角数学规范
对 MediaPipe 21 点 `worldLandmarks` 中每组三点 `(A, B, C)`：
- $\vec{u} = B - A$，$\vec{v} = C - B$，夹角 $\theta = \arccos(\text{clamp}(\frac{\vec{u}\cdot\vec{v}}{\|\vec{u}\|\|\vec{v}\|}, -1, 1)) \times \frac{180}{\pi}$。
- 0° 代表伸直，正值代表掌侧屈曲，并做生理极限 `coerceIn`：
  - **拇指 `[0]`**：`(0,1,2) ∈ [0,70]`，`(1,2,3) ∈ [0,80]`，`(2,3,4) ∈ [0,90]`
  - **食指 `[1]`**：`(0,5,6) ∈ [0,95]`，`(5,6,7) ∈ [0,110]`，`(6,7,8) ∈ [0,80]`
  - **中指 `[2]`**：`(0,9,10) ∈ [0,95]`，`(9,10,11) ∈ [0,110]`，`(10,11,12) ∈ [0,80]`
  - **无名指 `[3]`**：`(0,13,14) ∈ [0,95]`，`(13,14,15) ∈ [0,110]`，`(14,15,16) ∈ [0,80]`
  - **小指 `[4]`**：`(0,17,18) ∈ [0,95]`，`(17,18,19) ∈ [0,110]`，`(18,19,20) ∈ [0,80]`
- **`palmQuat`**：由腕部 `0`、食指根 `5`、小指根 `17` 与中指根 `9` 构建右手局部正交基并转换为单位四元数 `[x, y, z, w]`。
- **`OneEuroFilter`**：默认 `minCutoff = 1.2`，`beta = 0.015`，`dCutoff = 1.0`。

### 2.2 本地离线 WebView 集成（暂不做深度优化，先稳定跑通）
- 使用 `WebViewAssetLoader` 映射 `https://appassets.androidplatform.net/assets/web-twin/index.html`（避免 `file://` 下加载 `.glb` 报跨域拦截）。
- 主线程以 30Hz 节流向 `webView` 注入 `window.__HANDREHAB_BRIDGE__?.onHandFrame(json)`，并暴露 `AndroidHost` 接口（`setCaptureActive`、`setCameraPreviewVisible`、`switchCamera`、`setDataSource`）。
- 当 Web 切换至 **P02** 时触发 `setCaptureActive(true)` 并默认在右上/右下角提供可点击折叠的相机小窗（方便确认手是否在画面内）；回到 **P01** 时自动 `setCaptureActive(false)` 暂停摄像头。

---

## 3. `web-twin/` 手机端页面实现（严格对齐 P01 与 P02 设计稿）

**复用 M1 成果**：直接复用 M1 已验证的 `HandRig3D.tsx`、`GhostHandOverlay.tsx`、`webxrHandRig.ts`、`handKinematics.ts`、`androidBridge.ts`；**保持界面清爽优美，禁止堆砌密集小字**。

### 3.1 路由与移动端布局壳（`390×844` 移动优先）
- 在 `web-twin/src/` 新增移动端主路由与底部 3 Tab 导航（`训练` / `AI 助手` / `档案`），M2 先完成 `训练` Tab 下的 **P01 康复首页** 与 **P02 数字孪生实时训练**（`AI 助手` 与 `档案` 在 M2 显示简洁优雅的“下一阶段开放”占位卡片，将在 M3 填满）。
- **隐藏开发者冗余组件**：将 M1 的 `DebugDrawer`（15-DOF 滑块）与 `PairingModal` 从默认主视图隐藏，仅保留一个不显眼的设置/调试入口供开发期测试；主界面不展示密集性能数据或大段免责文本（通过标题旁小图标 `ⓘ` 按需弹窗查看）。

### 3.2 P01 康复首页（`HomePage.tsx` 对齐 `AI绕指柔_P01_康复首页.svg`）
- 浅色医疗清新风格（`#F8FAFC` 背景 + `#FFFFFF` 卡片 + `#1E6BFF` 主蓝）。
- **顶栏**：左侧标题 `AI 绕指柔`，右侧 `视觉 / 手套` 胶囊切换（点击 `手套` 弹出简洁提示：当前未连接 BLE 手套，可预览仿真测试源）。
- **4 步引导条**：`01 采集` -> `02 评估` -> `03 方案` -> `04 跟练`。
- **“今日康复方案”核心卡片**：保留设计稿精简排版——右侧 `AI 定制` 胶囊（M2 标注离线默认方案）、重点提示（如 `重点 · 五指伸展与对指`）、目标角度（`目标 ≥ 65°`）、2 项关联子卡片（`抓取苹果` / `拇指对指`，M2 阶段点击 `抓取苹果` 提示 M3 开放）、底部简洁标签（`约 15 分钟` · `中等强度`）。
- **双操作按钮**：主按钮 **`开启视觉跟练`**（跳转 P02 孪生训练）、次按钮 **`重新手部评估`**（跳转 P02 评估模式）。

### 3.3 P02 数字孪生评估与训练页（`TwinTrainingPage.tsx` 对齐 `AI绕指柔_P02_数字孪生评估.svg`）
- 深色沉浸舞台（`#0F172A`），全屏渲染 M1 的 `HandRig3D`，**实时展示手机采集到的真实手部姿态**。
- **顶栏**：返回箭头 + 标题 `数字孪生训练` + 右上角控制按钮（翻转前后摄 / 折叠相机小窗 / `ⓘ` 数据来源说明）。
- **顶部状态胶囊（清爽单行）**：左侧 `视觉追踪中`（青蓝呼吸灯 `#00E5FF`）或未检测到手时的柔和提示 `请将手置于镜头前`；右侧单指状态徽章（如 `中指 · 偏弱` `#FF4D5A` 或 `五指状态正常` `#10B981`）。
- **底部 3 项精简指标卡**（大数字 + 2~4 字短标签，严禁多余小字）：
  - `目标指角度`（如 `58°`）
  - `协同指数`（如 `0.78`）
  - `动作流畅`（如 `86%`）
- **数字孪生训练双模式切换（属于数字孪生训练部分，非游戏）**：
  1. **五指伸展（整手张开 <-> 握拳）**：实时统计伸展达标次数与组数（如 `2 / 3 组`），可开启幽灵手半透明示范。
  2. **拇指对指捏合（拇指依次与食/中/无名/小指捏合）**：高亮当前目标手指指环，判断拇指与目标指是否完成有效对指并计数（同时提示其余手指尽量放松）。
- 底部主按钮：**`完成本次训练`**（M2 显示简洁本次完成次数与达标手指摘要浮层，M3 将正式跳转 P04 五维结算报告）。

### 3.4 打包同步脚本（`scripts/sync_web_to_android.ps1`）
- 编写一键 PowerShell 脚本：在 `web-twin/` 执行 `npm run build` 后，清空并复制 `web-twin/dist/*` 到 `android-app/app/src/main/assets/web-twin/`，供 Android Studio / Gradle 直接打包。

---

## 4. 验收标准与验证命令

1. **Android 端 JVM 单元测试**：
   ```powershell
   cd handrehab2027/android-app
   .\gradlew.bat testDebugUnitTest
   ```
   - `Kinematics15DofTest`：验证标准伸直/半屈曲 `worldLandmarks` 解算出的 15 个角度误差 `< 1.0°` 且全部符合生理限幅，验证 `palmQuat` 模长为 `1.0 ± 1e-4`。
   - `OneEuroFilterTest`：验证注入高频抖动噪声后标准差降低 `>= 50%`。
   - `HandFrameModelsTest`：验证纯视觉模式下 `tension5 == null`、`imu == null` 且序列化字段与 `protocol/schema/hand_state_frame.schema.json` 一致。
2. **前端校验、构建与同步**：
   ```powershell
   cd handrehab2027/web-twin
   npm run lint
   npm test
   npm run build
   cd ../..
   .\handrehab2027\scripts\sync_web_to_android.ps1
   ```
3. **Android APK 构建**：
   ```powershell
   cd handrehab2027/android-app
   .\gradlew.bat assembleDebug
   ```
4. **真机纯离线闭环实测（无电脑、无后台服务）**：
   - 手机断网安装 Debug APK，打开后首先呈现清爽的 P01 康复首页。
   - 点击“开启视觉跟练”进入 P02，手机架于桌面、后置摄像头拍手，屏幕中的 3D 虚拟手能够流畅、实时、无反向错误地镜像手部张开、握拳与五指对指姿态；分别跑通“五指伸展”和“拇指对指捏合”两项数字孪生练习计数。
   - 切换前置摄像头确认方向正确；返回 P01 确认摄像头自动休眠且界面清爽无冗余小字。
