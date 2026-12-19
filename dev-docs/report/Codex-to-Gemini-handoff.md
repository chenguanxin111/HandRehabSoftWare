# Codex → Gemini 接手说明

更新于 2026-12-19。本文件取代 C00-core-checkpoint.md 中的进度描述。请直接在 handrehab2027 现有工作区继续，先看 git status 和差异。已有改动尚未提交，不要 reset、清理未跟踪文件或覆盖用户的 LongCat 主备改动。只在本项目内工作，保持比赛匿名，密钥和真实患者数据不得进仓库。

## 可以直接转发的任务

> 阅读 dev-docs/report/Codex-to-Gemini-handoff.md，接手剩余开发与生产接线。先确认 R2 进度，优先交付 G81 和 C82 中的四指单指屈伸预览接线，再处理 G72 方案与首页。保留 Codex 已接好的 G61、G71、实时语音和助手。只跑相关检查，交付可用 APK、改动清单与真机未验证项。暂不接蓝牙，不远程部署。

用户已转交后续工作。原 R2 开工单的白名单适用于独立预览阶段。生产接线也由接手者负责，先核对有没有并行编辑。总计划、接口、验收用例分别见 [总计划](../plans/M6-M12-development-roadmap.md)、[联调清单](../plans/M6-M12-integration-and-tests.md)、[R2 开工单](../plans/R2-gemini-start.md)。另见 [M6 语音设计](M6-handoff-realtime-voice-plan.md) 和 [R1 交付](gemini/R1-handoff.md)。

## 当前交付

- C00 的接口在 web-twin/src/types/experience.ts。十个快照位于 src/dev/fixtures/experience.ts，合成用例位于 protocol/samples/rehab-v2。G00 与 R1 独立预览均已有交接。
- P02 跟练接入 G61 字幕、关麦、引擎选择和训练控制。P03 果园接入 G61 暂停和结束，保留原紧凑语音区。普通暂停清除半次动作，恢复需确认。风险暂停后只允许结束，关麦独立。P04 接入 G71 结算和次数趋势，沿用原疲劳反馈，未接 G71 的完整反馈表单及档案页。没有有效帧或存在仿真帧时不保存本次报告。旧模拟记录保留但从正常读取中过滤。
- 实时语音三处入口为 backend/app/agent/realtime_voice.py、android-app/app/src/main/java/com/handrehab/twin/bridge/RealtimeVoiceSession.kt、web-twin/src/adapters/useTrainingVoice.tsx。安卓原生录放 PCM，服务器代理百炼，Web 只收事件。处理抢话、转写晚于 response.done、风险音频拦截、控制回执和故障回退。当前仅支持暂停、风险停练和关闭陪伴，不允许模型操纵硬件或自动恢复。
- P05 助手接入安全、校准、复盘、知识和任务卡。端云规则位于 training/triage.ts 与 backend/app/agent/triage.py。按账号和手别保存可清除的常用时间，位置在调整难度抽屉。单次口述时间优先。方案需用户确认，开合训练读取采纳角度、保持时长及组数。时长仍是预计值，尚无跨项目统一倒计时。云端多患者学习与审批下发未完成。

## 已部署与验证

- 通过 ssh tencent 部署到 /opt/handrehab/repo/backend，仅重启 handrehab-backend.service。备份 /opt/handrehab/backups/core-20261219T154143Z 内含原文件、manifest.json 和 SQLite 一致性快照。清单中空值表示本轮新增。未覆盖 .env 或数据库。临时隔离目录 /opt/handrehab/stage.EixWcsqx 只供排查。回滚应先核对后续改动，仅恢复对应代码文件，避免用旧快照覆盖新增数据。
- 线上 https://134.175.40.66:8443/handrehab/health 已确认 realtime 可用，默认 cascade。测试时用新版安卓云端登录，进入跟练，详情选择实时全双工，再点开麦。果园从信息面板选择引擎。单独助手页仍为按键语音和流式回复。
- 公网 WSS 路径 /handrehab/ws/agent/realtime，Authorization Bearer。临时演示令牌已撤销。合成语音问进度，隔离环境回答 3/8，线上返回音频。疼痛句收到 emergency_stop、回执、零模型音频。偏好 5 分钟和口述 3 分钟分别得到 300 和 180 秒。
- 后端 20 项关键检查通过，前端 51 项通过。最后接线后 npm run lint 和 npm run build 通过，Three.js 有体积提示。390×844 浏览器跑过跟练、果园暂停与确认恢复，模拟安卓桥验证风险回执 applied、无恢复入口。未安装到手机，真机回声、打断、权限、后台、弱网和长期轮转待验。旧 HTTP 接口的用户隔离、旧基线来源、完整评估有效性仍待核查，不可用于临床判断。

## 下一步优先级

1. 新增独立手套预览路由，替换 App.tsx 中 previewMock 进入整手仿真跟练的旧入口。食指、中指、无名指、小指四选一，只做弯曲、伸展和完整屈伸。拇指不参与，切换及退出复位。不要从预览向评价、基线、同步、助手或成绩发送任何数据。当前旧仿真入口仍在。
2. 同步首页、详情和训练的任务清单、剩余量和估时。现有三关尚未按方案动态生成。处理无记录、过期卡、风险后禁用、旧档案、未同步和撤回。继续完善助手可操作知识卡及数据来源。后续再做乒乓和云端管理。
3. 真机优先检查第一次授权后是否开麦、播报中打断、疼痛停练、切后台释放、断网回退、左右手切换与重置。无需重复全量回归。

在项目根目录用 PowerShell 构建，任一步失败先修复。同步脚本会重建 Android 离线 Web 资源，先确认目录无人工修改。

```powershell
Set-Location web-twin
npm run lint
npm test -- coachSafety voiceBridge voiceIntentRouter extensionTracker g61VoiceControls g71SessionReport
npm run build
Set-Location ..
.\scripts\sync_web_to_android.ps1 -SkipBuild
Set-Location android-app
.\gradlew.bat assembleDebug --console=plain
```

已同步本轮 Web 资源，assembleDebug 构建成功，APK 在 android-app/app/build/outputs/apk/debug/app-debug.apk。只改展示层无需部署后端。后端相关检查在 backend 目录运行 .venv/Scripts/python.exe -m pytest -q tests/test_realtime_voice.py tests/test_prescription_engine.py tests/test_sessions_sync.py tests/test_voice_api.py，使用独立测试数据库及离线规则。
