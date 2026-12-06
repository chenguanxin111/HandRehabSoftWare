# HandRehab2027 云端后端服务器部署文档

> 适用版本：`main` 分支（`handrehab2027/backend/`）  
> 目标：将独立 FastAPI 后端（云端 RAG 智能体 + 五维重算 + 左右手档案/会话持久化 + WebSocket 转发）部署至 Linux 云服务器，供手机 App 通过 **4G / 5G / 任意 WiFi** 随时直连。

---

## 一、服务器最低配置建议

| 项目 | 最低推荐 | 说明 |
|---|---|---|
| **CPU / 内存** | 1 核 1 GB（推荐 2 核 2 GB） | 当前后端纯轻量 Python + SQLite + BM25 RAG，常驻内存仅约 **80~150 MB** |
| **操作系统** | Ubuntu 22.04 / 24.04 LTS（或 Debian 12） | 下文命令以 Ubuntu 为例 |
| **公网网络** | 需可访问目标大模型 API 域名 | `api.longcat.chat` 或 `api.deepseek.com`（国内云服务器均可直连） |
| **开放端口** | `8000`（直连测试）或 `80 / 443`（配 Nginx + HTTPS 推荐） | 需同时在云厂商控制台**安全组**与系统防火墙放行 |

> **关键运行约束**：本服务同时承载 SQLite WAL 与内存态 WebSocket `RoomHub`，**必须保持单进程运行（`--workers 1`）**，请勿调大 `--workers`，否则会导致 WebSocket 房间不同步或 SQLite 锁冲突。

---

## 二、拉取代码与准备 `.env` 配置

登录云服务器后执行：

```bash
# 1. 拉取仓库
mkdir -p /opt/handrehab && cd /opt/handrehab
git clone https://github.com/chenguanxin111/HandRehabSoftWare.git repo
cd /opt/handrehab/repo/handrehab2027/backend

# 2. 创建数据持久化目录与环境变量文件
mkdir -p data
cp .env.example .env
chmod 600 .env
nano .env
```

按实际选用模型填写 `.env`（**切勿提交到 Git**）：

```env
APP_HOST=0.0.0.0
APP_PORT=8000
SQLITE_PATH=./data/handrehab.db

# LLM 运行模式: openai_compat | offline_rules
LLM_MODE=openai_compat

# --- 方案 A：前期测试（LongCat-2.5） ---
LLM_PROVIDER=longcat
LLM_BASE_URL=https://api.longcat.chat/openai/v1
LLM_MODEL=LongCat-2.5
LLM_API_KEY=请替换为您的真实API密钥
LLM_TIMEOUT_SEC=35
LLM_TEMPERATURE=0.3

# --- 方案 B：稳定正式部署（推荐 DeepSeek，响应约 2~5 秒） ---
# LLM_PROVIDER=deepseek
# LLM_BASE_URL=https://api.deepseek.com/v1
# LLM_MODEL=deepseek-chat
# LLM_API_KEY=请替换为您的DeepSeek密钥
# LLM_TIMEOUT_SEC=25
# LLM_TEMPERATURE=0.3
```

---

## 三、部署方式（二选一）

### 方式一：Docker 一键部署（推荐，环境零差异）

项目已内置 `handrehab2027/backend/Dockerfile`。

```bash
cd /opt/handrehab/repo/handrehab2027/backend

# 1. 构建镜像
docker build -t handrehab-backend:latest .

# 2. 启动容器（挂载 ./data 持久化 SQLite，自动重启）
docker run -d \
  --name handrehab-backend \
  --restart unless-stopped \
  -p 8000:8000 \
  --env-file .env \
  -v "$(pwd)/data:/app/data" \
  handrehab-backend:latest

# 3. 查看启动日志
docker logs -f --tail 50 handrehab-backend
```

> **若服务器拉取 `python:3.12-slim` 缓慢**：可配置 Docker 镜像加速源，或在 `Dockerfile` 的 `pip install` 加上 `-i https://pypi.tuna.tsinghua.edu.cn/simple`。

**后续拉代码更新重启**：
```bash
cd /opt/handrehab/repo && git pull
cd /opt/handrehab/repo/handrehab2027/backend
docker build -t handrehab-backend:latest .
docker rm -f handrehab-backend
docker run -d --name handrehab-backend --restart unless-stopped \
  -p 8000:8000 --env-file .env -v "$(pwd)/data:/app/data" handrehab-backend:latest
```

---

### 方式二：Linux 原生 Python + `systemd` 部署（最省内存）

适合不想装 Docker 的轻量云服务器：

```bash
# 1. 安装 Python 3.11 / 3.12 与 venv
sudo apt update && sudo apt install -y python3 python3-venv python3-pip

# 2. 创建虚拟环境并安装依赖
cd /opt/handrehab/repo/handrehab2027/backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple

# 3. 先运行测试确认环境正常
.venv/bin/pytest -q
```

创建 `systemd` 守护服务（开机自启、崩溃自动拉起）：

```bash
sudo tee /etc/systemd/system/handrehab-backend.service > /dev/null <<'EOF'
[Unit]
Description=HandRehab2027 Cloud Agent & Backend Hub
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/handrehab/repo/handrehab2027/backend
EnvironmentFile=/opt/handrehab/repo/handrehab2027/backend/.env
ExecStart=/opt/handrehab/repo/handrehab2027/backend/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now handrehab-backend
sudo systemctl status handrehab-backend
```

**常用维护命令**：
```bash
sudo journalctl -u handrehab-backend -f   # 实时查看日志
sudo systemctl restart handrehab-backend  # 修改 .env 或拉代码后重启
```

---

## 四、Nginx 反向代理与 HTTPS（有域名时推荐）

如果暂时没有域名，直接用 `http://<服务器公网IP>:8000` 即可（App 已适配明文 HTTP 联调）；若有域名，强烈建议套一层 Nginx + HTTPS，**重点要把超时调到 `90s`（避免思考模型超过 Nginx 默认 60s 报 504）并透传 WebSocket 头**：

```nginx
server {
    listen 80;
    server_name your-domain.example.com;

    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;

        # WebSocket 协议升级头（/ws/device & /ws/viewer 必需）
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 兼容思考型大模型（LongCat-2.5 等）最长响应耗时
        proxy_connect_timeout 15s;
        proxy_read_timeout 90s;
        proxy_send_timeout 90s;
    }
}
```

配置完后申请免费 HTTPS 证书：
```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d your-domain.example.com
```

---

## 五、部署后 4 步验收清单

在服务器本机或您自己电脑上依次执行：

```bash
# 1. 健康检查（确认 llmConfigured 为 true）
curl -s http://<服务器IP>:8000/health
# 期望输出包含：{"status":"ok",...,"llmConfigured":true,"version":"1.0.0"}

# 2. 检查知识库加载条数（期望 >= 16）
curl -s http://<服务器IP>:8000/api/agent/status

# 3. 实测云端 RAG 对话接口
curl -s -X POST http://<服务器IP>:8000/api/agent/chat \
  -H "Content-Type: application/json" \
  -d '{"userId":"verify","handedness":"right","message":"早上起来手指僵硬怎么放松？","fatigue":2}'

# 4. 确认本地文档调试页可打开（可选，上线公网后如不需公开可将 /docs 屏蔽）
# 浏览器访问：http://<服务器IP>:8000/docs
```

---

## 六、手机 App 连接云服务器方法

后端验收通过后，手机端**无需插数据线、无需连同一 WiFi（直接用手机 4G/5G 或任意 WiFi）**：

1. 打开手机上的 **AI 绕指柔 App** → 底部切换至 **「AI 助手」**；
2. 点击顶栏标题下方的状态胶囊（`离线模式 · 点此连云端` 或 `云端智能体`）；
3. 在「后端服务器地址」输入框填入：
   - 无域名直连：`http://<服务器公网IP>:8000`
   - 有域名 HTTPS：`https://<你的域名>`
4. 点击 **「保存并测试连接」**：
   - 提示 `连接成功！已接入云端大模型 ...` 即完成绑定，状态胶囊自动变绿；
   - 可顺手点下方 **「同步本地档案」** 将手机历史记录同步到云服务器 SQLite；
   - 该地址会持久保存在手机本地，下次打开 App 自动连云端，断网时仍无缝退回端侧离线规则模式。

---

## 七、数据备份与安全提醒

1. **SQLite 热备份**（含训练档案、左右手基线、采纳处方与 AI 对话记录）：
   ```bash
   sqlite3 /opt/handrehab/repo/handrehab2027/backend/data/handrehab.db ".backup /opt/handrehab/backup_$(date +%F).db"
   ```
2. **防火墙只开必需端口**：使用 `ufw` 仅放行 SSH (`22`) 和服务端口 (`8000` 或 `80/443`)，不要开放多余端口。
3. **API Key 轮换**：只需修改服务器上的 `backend/.env` 并重启容器/服务，**无需重新编译或更新手机 APK**（切换 `LongCat-2.5` ↔ `DeepSeek` 同样只需改服务器 `.env` 并重启）。
