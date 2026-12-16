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
- **全端自适应 UI 与中英双语**：「冰晶晨露 / 星钻夜幕」双主题（英文 `Light / Dark / System`）+「璀璨 / 柔和」两档光效；原生支持简体中文（`zh-CN`）与英文（`en`）实时切换与账号级语言同步；桌面端悬浮三栏 + 专注模式；移动端纯净四级钻取（L1 笔记本 → L2 分区 → L3 页面 → L4 沉浸编辑）。

---

## 快速开始

### 环境要求

- Node.js `>= 22.13`（推荐本项目验证环境 **Node.js `v26.13.0`**，原生内置 `node:sqlite`）

### 1. 安装依赖与配置环境变量

```bash
npm install
cp .env.node.example .env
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
npm run init-admin -- --username admin@airnote.local --display-name 管理员 --password 'YourStrongPassword!1' --locale zh-CN
```

> 可选 `--locale zh-CN|en` 指定首位管理员的初始界面与欢迎示例笔记本语言（默认 `zh-CN`）。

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

### 6. Cloudflare 部署（免服务器 · 免 Docker）

适合没有 NAS / VPS 的个人与小团队：免费 Workers 计划即可零绑卡部署私有 HTTPS 实例（`https://<名称>.<子域>.workers.dev`），首次访问时在网页上创建首位管理员。提供三条部署路线，按你的使用习惯任选其一：

| 路线 | 适合谁 | 需要准备 | 后续升级 |
| :--- | :--- | :--- | :--- |
| 一：Fork 后导入（推荐） | 长期使用，希望升级省心 | GitHub 账号 | 在 GitHub 点 **Sync fork**，自动重新部署 |
| 二：一键部署按钮 | 先花 3 分钟体验 | GitHub 账号 | 首次添加同步工作流，之后在 Actions 中运行 |
| 三：本机命令行（wrangler） | 习惯命令行，或没有 / 不想授权 GitHub | 本机 Node.js `>= 22.13` 与 Git | 本机 `git pull` 后重新执行部署命令 |

三条路线最终都用仓库中同一份 `wrangler.jsonc` 执行 `wrangler deploy`，部署出的实例完全一样，区别只在构建在哪里运行、以后怎么升级。

#### 路线一：先 Fork 再导入 Cloudflare（推荐长期使用，升级最省心）

1. 点击本仓库右上角 **Fork**，将 `airnote-app/cloud` 复刻到你的 GitHub 账号下；
2. 登录 Cloudflare 控制台 → **Workers & Pages → 创建（Create）→ 导入现有 Git 仓库**，选择你 Fork 的仓库；
3. 构建命令填 `npm run build`，部署命令填 `npm run deploy`（其余保持默认；`MASTER_KEY` 可不填，首次启动自动生成，Durable Object 会按 `wrangler.jsonc` 自动创建）；
4. **后续升级**：上游发布新版本时，直接在你 Fork 的 GitHub 仓库点击原生 **Sync fork → Update branch**，Workers Builds 即自动构建上线，Durable Object 数据无损保留，也支持保留你自己的代码定制。

#### 路线二：Deploy to Cloudflare 一键部署（3 分钟快速体验）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/airnote-app/cloud)

点击上方按钮并授权 GitHub，向导会按 `package.json` 自动预填构建命令（`npm run build`）与部署命令（`npm run deploy`），几分钟即可上线。

- **注意（与 Fork 路线的区别）**：Cloudflare 一键按钮会在你账号下**新建一个独立仓库**（不是 Fork，因此没有 GitHub 原生 `Sync fork` 按钮），且平台限制不会导入 `.github/` 目录。
- **后续升级**：首次升级前需一次性添加同步工作流——在你仓库页面点击 **Add file → Create new file**，文件名填 `.github/workflows/sync-upstream.yml`，内容复制自上游 [sync-upstream.yml](https://github.com/airnote-app/cloud/blob/main/.github/workflows/sync-upstream.yml) 并提交到 `main`。之后每次升级：进入 **Actions → Sync Upstream AirNote Cloud → Run workflow**，工作流会将代码镜像为上游最新版本（保留你在 `wrangler.jsonc` 中的 Worker 名称、R2 绑定与变量取值），推送后 Workers Builds 自动重新部署。注意：此方式会覆盖你对代码的自定义修改；若上游更新了 `.github/workflows/` 下的文件，需按同样方式手动更新。
- **部署后仓库为空、首次构建在「Cloning repository」失败**：通常是 Cloudflare 的 GitHub 应用无权写入新建的仓库。请在 GitHub「Settings → Applications → Installed GitHub Apps → Cloudflare Workers and Pages → Configure」中将仓库访问设为 **All repositories** 并接受待确认的权限更新，或在部署向导中不勾选创建私有仓库；随后删除空仓库与对应 Worker，重新点击部署按钮。

#### 路线三：本机命令行部署（wrangler，无需 GitHub 账号）

不需要 GitHub 账号，也不用授权 Cloudflare 访问你的代码仓库；只需本机安装 Node.js `>= 22.13` 与 Git：

```bash
git clone https://github.com/airnote-app/cloud.git && cd cloud
npm install
npx wrangler login     # 在浏览器中登录 Cloudflare 并授权 wrangler
npm run deploy:cf      # 构建前端并部署到你的 Cloudflare 账号
```

- **首次部署**：若账号还没有 workers.dev 子域，wrangler 会提示注册一个，按提示输入名称即可。部署完成后终端会打印实例地址（默认 `https://airnote-cloud.<你的子域>.workers.dev`），打开后创建首位管理员。`MASTER_KEY` 无需设置，首次启动自动生成；Durable Object 会按 `wrangler.jsonc` 自动创建。
- **Worker 名称**：默认 `airnote-cloud`，即地址中的 `<名称>`。如需自定义，请在首次部署前修改 `wrangler.jsonc` 的 `name`，之后保持不变——本机部署以这个字段为准，改名后（包括只在 Cloudflare 面板改名、本地未同步）再次部署会另外创建一个空的新实例。
- **后续升级**：在仓库目录执行下面的命令，Durable Object 数据无损保留：

  ```bash
  git pull && npm install && npm run deploy:cf
  ```

  若你改过 `wrangler.jsonc`（如自定义名称或启用 R2），请改用 `git stash && git pull && git stash pop` 拉取更新；如遇冲突，保留你自己的 `name` 与 `r2_buckets`，其余以上游为准。
- **无浏览器环境或 CI**：跳过 `wrangler login`，改为设置环境变量 `CLOUDFLARE_API_TOKEN`（在 Cloudflare 面板用「编辑 Cloudflare Workers」模板创建）与 `CLOUDFLARE_ACCOUNT_ID`，再执行 `npm run deploy:cf`。

#### 架构、配额与安全说明

- **运行架构**：前端静态资源由 Workers Static Assets 边缘托管；`/api/*` 进入单个 SQLite Durable Object（全部用户、笔记、FTS5 索引与默认附件都存在其中）；多端实时同步走 WebSocket Hibernation（心跳由边缘自动应答，空闲不计时长）。
- **免费额度与限制**：Workers Free 计划无需绑卡，每日 10 万次请求，SQLite Durable Objects 存储账号合计 5 GB（2026-12 在未绑卡免费账号实测：单个实例写入 1.3 GB 正常，Durable Object 单次请求的 CPU 预算足以完成 PBKDF2 登录、Argon2 迁移验签与 20 MB 备份加解密）。附件默认分块存入 Durable Object；如需更大附件空间，可开通 R2（免费 10 GB，需绑卡）并创建存储桶，然后在你仓库的 `wrangler.jsonc` 中加入 `"r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "<存储桶名>" }]`，旧附件仍可正常读取（同步上游时会保留该配置）。
- **主密钥 `MASTER_KEY`（加密 2FA 密钥）**：一键向导中预填为 `auto`（Fork 路线与命令行路线可不填），保持即可——首次启动时自动生成并保存在 Durable Object 中（仅避免明文存储，不隔离整库泄露）。如需自行管理，可替换为 `openssl rand -hex 32` 生成的 64 位十六进制值（命令行路线：在首次打开网页前执行 `npx wrangler secret put MASTER_KEY`）；实例首次启动后**不可更改**，否则会拒绝启动并提示恢复原值。
- **安全差异**：Workers 平台限制 PBKDF2 最多 100,000 次迭代，Cloudflare 实例的密码哈希采用 `PBKDF2-SHA256 (100k)`（Node/Docker 版仍为 Argon2id），两种格式在两端都能验证。

#### 在 NAS / Docker 与 Cloudflare 之间迁移

在「设置 → 导入/导出」中导出 `.airnote` 备份，再到目标实例导入即可，原密码、2FA 与恢复码在两端均可继续使用（NAS 的 Argon2 密码在 Cloudflare 首次登录成功后会自动改存为 PBKDF2）。Cloudflare 实例的附件总量超过单包上限（默认 30 MB）时会自动**分卷导出**（第 1 卷为数据、其余为附件）；从 NAS 迁往 Cloudflare 前，请在 NAS 上点击「分卷导出」。导入时一次性选中全部分卷文件即可。

本地调试 Cloudflare 版本：

```bash
npm run dev:cf       # 构建前端并以 wrangler dev 本地运行（本地 Durable Object 模拟）
npm run test:cf      # 在真实 workerd + SQLite Durable Object 中运行测试
npm run deploy:cf    # 使用本机 wrangler 登录直接部署（即路线三）
```

### 7. 桌面端打包（Pake / macOS）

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
npm run typecheck   # TypeScript 严格类型检查（Node 与 Cloudflare Worker 两套配置）
npm test            # 运行全部认证、2FA、隔离、FTS5、附件与跨运行时适配器自动化测试
npm run test:cf     # 在真实 workerd + SQLite Durable Object 中运行 Cloudflare 测试（需先 npm run build:client）
npm run build       # 验证生产态前后端打包构建
```
