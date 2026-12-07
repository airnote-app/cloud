# AirNote Cloud

> 轻盈、私密、现代的个人与受邀小团队私有化云端记事本（类 OneNote 三级结构 + 液态琉璃双主题 + 自选 2FA + 严格用户数据隔离）。

- **官方网站**：[https://ainote.uk](https://ainote.uk)
- **AirNote 产品家族**：
  - **AirNote Cloud（本仓库 · 私有云端版）**：[airnote-app/cloud](https://github.com/airnote-app/cloud) — 自托管 Web + Pake 桌面端（`AirNote Cloud.app` / `com.airnote.cloud.desktop`）
  - **AirNote Personal（单机个人离线版）**：[airnote-app/personal](https://github.com/airnote-app/personal) — 纯离线本地 SQLite + Touch ID 应用锁，可与 Cloud 版同机共存

![AirNote 桌面端界面预览（冰晶晨露主题）](./docs/assets/preview-desktop.png)

![AirNote 移动端界面预览（笔记本 · 分区 · 沉浸编辑）](./docs/assets/preview-mobile.png)

完整设计规格与交互原型位于 [docs/README.md](./docs/README.md)。

---

## 核心特性

- **三级结构化笔记（OneNote 心智）**：笔记本 → 彩晶分区 → 页面/子页面，支持星标置顶、跨分区移动、拖拽/按键排序、软删除回收站（恢复/彻底删除/清空）。
- **TipTap 富文本与隔离附件**：H1–H3、加粗/斜体/下划线/删除线/高亮、待办清单、琉璃提示卡（Callout）、语法高亮代码块、表格、分割线、`/` 斜杠命令菜单、截图粘贴/上传、每用户物理隔离附件目录（`data/uploads/<user_id>/`）与防 XSS 下载响应头。
- **SQLite WAL + FTS5 毫秒级全文检索**：桌面端 `⌘K` / 移动端右上角搜索按钮直达，支持中英文混合检索与高亮片段，严格按 `user_id` 隔离。
- **封闭邀请制与自选 2FA**：禁止自助注册；Argon2id 密码哈希；用户登录后可自主开启/关闭标准 RFC 6238 TOTP（兼容 Google / Microsoft Authenticator，含 QR 码、移动端优先 Base32 复制与 `otpauth://` 直连、±30s 容错、防重放、8 组一次性备用恢复码）；IP + 账号双维度防爆破限流。
- **管理员控制台（严格隐私边界）**：仅 `admin` 可见，支持成员创建（自动生成高强度一次性初始密码）、启用/停用（停用即时吊销全部活跃 Session）、重置密码、解绑 2FA 与安全审计日志分页；**不提供任何读取或统计他人笔记的入口**。
- **全端自适应 UI**：「冰晶晨露 / 星钻夜幕」双主题 + 「璀璨 / 柔和」两档光效；桌面端悬浮三栏 + 专注模式；移动端纯净四级钻取（L1 笔记本 → L2 分区 → L3 页面 → L4 沉浸编辑）。

---

## 快速开始

### 环境要求

- Node.js `>= 22.13`（推荐本项目验证环境 **Node.js `v26.13.0`**，原生内置 `node:sqlite`）

### 1. 安装依赖与配置环境变量

```bash
npm install
cp .env.example .env
```

生成生产环境 32 字节加密主密钥（用于 AES-256-GCM 加密用户 TOTP Secret）：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

将输出的 64 位十六进制字符串填入 `.env` 的 `MASTER_KEY=`（开发态若留空将自动在 `data/.master.key` 生成持久化密钥；生产态 `NODE_ENV=production` 强制要求设置 `MASTER_KEY` 或已有 `data/.master.key`）。

### 2. 初始化首位超级管理员

#### 方式一：应用端引导初始化（推荐，开箱即用）

直接启动服务（本地运行或 Docker 容器启动）后，在浏览器首次打开 AirNote 地址：当检测到系统尚无任何用户时，页面会自动展示 **「初始化超级管理员」** 引导界面，填写管理员账号、显示姓名与密码后即可自动创建管理员并直接登录进入工作台。完成初始化后，该入口将**永久关闭**，系统自动切换为封闭邀请制。

#### 方式二：CLI 脚本初始化（适合自动化 / 无界面运维）

```bash
npm run init-admin
```

也支持非交互参数方式（生产容器环境可使用 `npm run init-admin:prod`）：

```bash
npm run init-admin -- --username admin@airnote.local --display-name 管理员 --password 'YourStrongPassword!1'
```

### 3. 开发模式运行

```bash
npm run dev
```

- 前端 Vite 开发服务器：`http://localhost:5173`（自动代理 `/api` 至 `http://127.0.0.1:3100`）
- 后端 Hono API 服务：`http://127.0.0.1:3100`

### 4. 生产单进程部署

```bash
npm run build && npm start
```

生产态单进程同时托管后端 `/api/*` 与前端构建产物 `dist/client`，默认监听 `http://127.0.0.1:3100`（可通过 `.env` 的 `HOST` / `PORT` 调整）。

#### 反向代理 HTTPS 示例（Nginx）

若通过公网或内网 HTTPS 反向代理访问，请在 `.env` 中设置 `TRUST_PROXY=true` 与 `COOKIE_SECURE=auto`（或 `true`）：

```nginx
server {
    listen 443 ssl http2;
    server_name note.example.com;

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 5. Docker 容器部署

仓库根目录已包含 `Dockerfile` 与通用 [docker-compose.yml](./docker-compose.yml)（默认映射 `3100:3100`，持久化挂载 `./data:/app/data`，支持通过 `AIRNOTE_PORT`、`MASTER_KEY` 等环境变量覆盖）：

```bash
# 本地构建并启动容器（首次启动前可配置 .env 中的 MASTER_KEY）
docker compose up -d --build
```

### 6. 桌面端打包（Pake / macOS）

可使用 [deploy/build-desktop-pake.sh](./deploy/build-desktop-pake.sh) 基于 [Pake](https://github.com/tw93/pake)（Tauri 2）将部署好的 AirNote 实例封装为轻量 macOS 桌面应用（`AirNote Cloud.app`，Bundle ID `com.airnote.cloud.desktop`，可与单机版 `AirNote Personal.app` 同机共存不覆盖）：

- **前置依赖**：Node.js `>= 22.12`、Xcode Command Line Tools、Rust/Cargo（`>= 1.85.0`）以及全局 `pake-cli`（`npm install -g pake-cli`）。

```bash
# 指定你的 AirNote 实例地址打包（输出至 dist/desktop/）
AIRNOTE_URL="https://note.example.com" ./deploy/build-desktop-pake.sh
```

脚本会自动将 `public/icon-512.png` 转换为 macOS `.icns` 图标并生成 `.dmg` 安装包（`dist/` 已列入 `.gitignore`）。如需在登录门户提供内部下载，可将生成的 `.dmg` 放到服务端 `./data/releases/AirNote.dmg`（或通过 `.env` 的 `DESKTOP_RELEASE_PATH` / `DESKTOP_DOWNLOAD_URL` 指定）。

---

## 数据备份与恢复

### 方式一：内置在线热备份命令（推荐，无需停服）

基于 Node.js `node:sqlite` 原生在线备份 API，WAL 模式下可零停机安全生成一致性快照：

```bash
npm run backup
# 或指定输出目录：
npm run backup -- /path/to/backup-dir
```

### 方式二：使用 `sqlite3` CLI 在线热备份

```bash
sqlite3 data/airnote.db ".backup 'data/backups/airnote-$(date +%Y%m%d-%H%M%S).db'"
```

> **完整容灾提示**：迁移或异地灾备时，请一并备份：
> 1. 数据库快照 `airnote-*.db`
> 2. 隔离附件目录 `data/uploads/`
> 3. `.env` 中的 `MASTER_KEY`（用于解密已开启 2FA 用户的 TOTP 密钥）

---

## 测试与质量校验

```bash
npm run typecheck   # TypeScript 全仓严格类型检查
npm test            # 运行全部认证、2FA、隔离、FTS5 与附件自动化测试
npm run build       # 验证生产态前后端打包构建
```
