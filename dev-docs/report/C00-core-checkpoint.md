# 核心开发交接快照

**用户目标**　先交 C00，尽量完成实时语音和 AI 助手核心。只跑关键验证。Gemini 已领取 G00，独立操作展示模块。分工与 T 编号见 [总计划](../plans/M6-M12-development-roadmap.md) 和 [验收矩阵](../plans/M6-M12-integration-and-tests.md)。

**已授权**　用户明确同意本地验证通过后备份部署，只重启 handrehab-backend.service。连接命令 ssh tencent。工作目录 /opt/handrehab/repo/backend，Python 在 .venv/bin/python。仅操作本项目，原有 .env、数据库和同机其他服务不可覆盖。不将密钥或个人数据放入日志和 APK。

**已落盘**　共享 UI 类型、十个快照和 rehab-v2 合成样例。新增实时代理 realtime_voice.py、Android RealtimeVoiceSession.kt、useTrainingVoice.tsx 与 P02/P03 接线。默认级联，语音手动开启，信息面板可试切实时。新增端云 triage、助手卡片与风险提前拦截，暂停和采纳参数接入，仿真隔离初步完成。现有本地 LongCat 主备改动属于之前工作，保留。未提交。

**已验证**　服务器旧服务健康、8443 HTTPS 健康、百炼模型真实握手 session.created / session.updated。Android compileDebugKotlin 成功。后端 test_prescription_engine.py 3 项通过。前端在最后一批助手修改前通过类型检查，需重跑。ADB 可见开发机，未安装。

**下一步**　先检查前端构建，补实时回执、风险问句及目标计次最小测试。用合成语音在隔离环境测百炼完整转写、音频与命令，确认 Nginx WSS。核对服务器原 config.py 差异，做带时间戳的私有备份并准备回滚，仅增量部署已验证后端，禁止上传本地 .env，重启本项目并复验。同步 Web 资源并打包 APK。真实免提、回声与 OPPO 未验证。M7 数据迁移、完整权限、M8 单指、M9 长期记忆等尚未完成。此快照不代表部署完成。
