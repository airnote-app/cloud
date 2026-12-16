<div align="center">
  <img src="public/icon-512.png" width="80" alt="AirNote Cloud Logo" />
  <h1>AirNote Cloud</h1>
  <p><strong>轻盈、私密、现代的个人与受邀小团队私有化云端记事本</strong></p>
  <p>
    <a href="https://workers.cloudflare.com/" target="_blank">
      <img src="https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    </a>
    <a href="https://www.docker.com/" target="_blank">
      <img src="https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white" alt="Docker" />
    </a>
    <a href="https://nodejs.org/" target="_blank">
      <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.13" />
    </a>
    <a href="https://github.com/airnote-app/cloud/releases" target="_blank">
      <img src="https://img.shields.io/github/v/release/airnote-app/cloud?logo=github&logoColor=white" alt="GitHub Release" />
    </a>
    <a href="https://www.gnu.org/licenses/agpl-3.0.html" target="_blank">
      <img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License: AGPL-3.0" />
    </a>
  </p>
  <p>
    <a href="https://ainote.uk/cloud/">官方网站</a> ·
    <a href="https://ainote.uk/deploy/cloudflare/">Cloudflare 部署指南</a> ·
    <a href="https://ainote.uk/compare/">版本对比</a> ·
    <a href="./README.md">English</a> | <strong>简体中文</strong>
  </p>
</div>

## 项目简介

**AirNote Cloud** 是一款面向个人与受邀小团队的私有化云端记事本，采用类 OneNote 三级结构（`笔记本 → 彩晶分区 → 页面/子页面`）与液态琉璃双主题。既可通过 Docker、群晖 NAS 或 Node.js 单进程自托管，也可免服务器、零绑卡直接部署至 Cloudflare Workers 免费计划，内置严格的用户数据隔离与自选两步验证（2FA）。

### AirNote 产品家族

| 版本 | 仓库地址 | 定位说明 |
| :--- | :--- | :--- |
| **AirNote Cloud（本仓库 · 私有云端版）** | [airnote-app/cloud](https://github.com/airnote-app/cloud) | 自托管 Web（Cloudflare Workers / Docker / Node.js）+ 可选 Pake 桌面端（`AirNote Cloud.app`） |
| **AirNote Personal（单机个人离线版）** | [airnote-app/personal](https://github.com/airnote-app/personal) | 纯离线 macOS 桌面应用，本地 SQLite + Touch ID 应用锁，支持单向导入单用户 Cloud 单文件 `.airnote` 备份并同机共存 |
| **AirNote 官方网站** | [airnote-app/site](https://github.com/airnote-app/site) | 产品总览、实时交互预览、选型自测与部署指南：[ainote.uk](https://ainote.uk/) |

## 界面展示

| 桌面端工作台（冰晶晨露主题） | 移动端四级钻取体验 |
| :---: | :---: |
| ![AirNote 桌面端界面预览（冰晶晨露主题）](./docs/assets/preview-desktop.png) | ![AirNote 移动端界面预览（笔记本 · 分区 · 沉浸编辑）](./docs/assets/preview-mobile.png) |

> 完整设计规格、架构决策与交互原型位于 [docs/README.md](./docs/README.md)。

## 核心特性

- **🗂️ 三级结构化笔记（OneNote 心智）**：笔记本 → 彩晶分区 → 页面/子页面，支持星标置顶、可折叠子页面、跨分区移动、拖拽/按键排序、软删除回收站（恢复/彻底删除/清空）。
- **✍️ TipTap 富文本与隔离附件**：H1–H3、加粗/斜体/下划线/删除线/高亮、待办清单、琉璃提示卡（Callout）、语法高亮代码块、表格、分割线、`/` 斜杠命令菜单、Markdown 粘贴渲染、图片鼠标拖拽缩放、截图粘贴/上传、每用户物理隔离附件目录（`data/uploads/<user_id>/`）与防 XSS 下载响应头。
- **🔍 SQLite WAL + FTS5 毫秒级全文检索**：桌面端 `⌘K` / 移动端右上角搜索按钮直达，支持中英文混合检索与高亮片段，严格按 `user_id` 隔离。
- **🔐 封闭邀请制与自选 2FA**：禁止自助注册；Node/Docker 采用 Argon2id 密码哈希（Cloudflare 采用 PBKDF2-SHA256）；用户可自主开启/关闭标准 RFC 6238 TOTP（兼容 Google / Microsoft Authenticator，含 QR 码、移动端优先 Base32 复制与 `otpauth://` 直连、±30 秒容错、防重放、8 组一次性备用恢复码）；IP + 账号双维度防爆破限流。
- **🛡️ 注重隐私边界的管理后台**：仅 `admin` 可见，支持成员创建（自动生成高强度一次性初始密码）、启用/停用（停用即时吊销全部活跃 Session）、重置密码、解绑 2FA 与安全审计日志分页；成员管理界面不提供浏览或阅读他人笔记的入口（管理员仅保留面向容灾与迁移的实例级 `.airnote` 全库导出/导入能力）。
- **☁️ 多形态灵活部署与实例迁移**：支持 Cloudflare Workers 免费免服务器部署（SQLite Durable Objects + WebSocket Hibernation）、Docker Compose、群晖 NAS 与 Node.js 单进程，Cloud 实例间可通过 `.airnote` 备份（含自动分卷导出）进行迁移。
- **🎨 全端自适应 UI 与中英双语**：「冰晶晨露 / 星钻夜幕」双主题 +「璀璨 / 柔和」两档光效；原生支持简体中文（`zh-CN`）与英文（`en`）实时切换与账号级语言同步；桌面端悬浮三栏 + 专注模式；移动端纯净四级钻取（L1 笔记本 → L2 分区 → L3 页面 → L4 沉浸编辑）。
- **🖥️ 可选 Pake 桌面端封装**：可将私有实例封装为轻量 macOS 应用（`AirNote Cloud.app`，Bundle ID `com.airnote.cloud.desktop`），与单机版同机共存不冲突。

## 技术栈

- **前端**：[React 19](https://react.dev/) · [Vite 6](https://vite.dev/) · [Tailwind CSS v4](https://tailwindcss.com/) · [TipTap 3](https://tiptap.dev/) · [i18next](https://www.i18next.com/)
- **后端**：[Hono](https://hono.dev/) · [Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html)（SQLite WAL + FTS5） · [Zod](https://zod.dev/) · [Argon2](https://github.com/ranisalt/node-argon2)
- **Cloudflare 边缘运行时**：[Cloudflare Workers](https://developers.cloudflare.com/workers/) · [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/) · [WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) · [Cloudflare R2](https://developers.cloudflare.com/r2/)（可选）

## 快速开始与部署

按你的环境与使用习惯任选一种部署方式：

| 部署方式 | 适合谁 | 需要准备 | 后续升级 |
| :--- | :--- | :--- | :--- |
| **Cloudflare：Fork 后导入（推荐）** | 长期免服务器使用，希望升级省心 | GitHub 与 Cloudflare 账号（免绑卡） | 在 GitHub 点 **Sync fork**，自动重新部署 |
| **Cloudflare：一键部署按钮** | 先花 3 分钟快速体验 | GitHub 与 Cloudflare 账号 | 首次添加同步工作流，之后在 Actions 中运行 |
| **Cloudflare：本机命令行（wrangler）** | 习惯命令行，或不想授权 GitHub | 本机 Node.js `>= 22.13` 与 Git | 本机 `git pull && npm install && npm run deploy:cf` |
| **Docker Compose（NAS / VPS）** | 群晖 NAS、家庭服务器或 VPS 自托管 | Docker 与 Docker Compose | `git pull && docker compose up -d --build` |
| **Node.js 单进程** | 本地开发或裸机直接部署 | Node.js `>= 22.13`（验证环境 `v26.13.0`） | `git pull && npm install && npm run build && npm start` |

### Cloudflare 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/airnote-app/cloud)

### Docker 最快启动（全新安装）

> **首次启动安全提示**：在创建首位超级管理员之前，任何能访问 `3100` 端口的客户端均可通过 `/api/auth/setup` 抢先注册为管理员。下方命令会将 `AIRNOTE_PORT=127.0.0.1:3100` 持久化写入 `.env`，确保首次初始化及后续 `docker compose up -d --build` 升级均仅绑定本地回环（`127.0.0.1:3100`）。在公网 VPS 上，请通过 SSH 隧道或带访问控制的受限反向代理完成初始化（或先用 CLI 初始化管理员），完成后再开放公网 HTTPS 反向代理。请在容器重建与升级期间始终保留同一份 `.env` / `MASTER_KEY`，更换主密钥将导致已有用户的 2FA 密钥无法解密。

```bash
git clone https://github.com/airnote-app/cloud.git && cd cloud
# 仅全新安装时复用已导出的 MASTER_KEY 或生成新的 64 位十六进制密钥，
# 并将 MASTER_KEY 与仅回环绑定 AIRNOTE_PORT=127.0.0.1:3100 以 0600 权限写入 .env（若 .env 已存在则跳过）
test -f .env || { KEY="${MASTER_KEY:-$(openssl rand -hex 32)}" && (umask 077 && grep -vE '^(MASTER_KEY|AIRNOTE_PORT)=' .env.node.example > .env && printf 'MASTER_KEY=%s\nAIRNOTE_PORT=127.0.0.1:3100\n' "$KEY" >> .env); }
AIRNOTE_PORT=127.0.0.1:3100 docker compose up -d --build
```

启动后在浏览器打开 `http://localhost:3100`（远程主机请配合 SSH 端口转发）完成 **「初始化超级管理员」** 引导。完成初始化后，该入口将**永久关闭**，系统自动切换为封闭邀请制。若随后通过公网 HTTPS 反向代理发布（见下方 Nginx 示例），请先确保代理正确覆盖并转发 `X-Forwarded-For` / `X-Forwarded-Proto`，保持 `.env` 中的 `AIRNOTE_PORT=127.0.0.1:3100`（且 shell 中不要导出冲突的 `AIRNOTE_PORT`），并将 `.env` 中的 `TRUST_PROXY=true` 与 `COOKIE_SECURE=auto`（或 `true`）启用后执行 `docker compose up -d` 重建容器，以确保 `Secure` Cookie 与按客户端 IP 限流生效（若仅在局域网直连、不经受信任反代，则保持 `TRUST_PROXY=false`）。

<details>
<summary><strong>☁️ Cloudflare Workers 三条部署路线详解</strong></summary>

三条路线最终都用仓库中同一份 `wrangler.jsonc` 执行 `wrangler deploy`，部署出的 HTTPS 实例（`https://<名称>.<子域>.workers.dev`）完全一样，区别只在构建在哪里运行、以后怎么升级。

#### 路线一：先 Fork 再导入 Cloudflare（推荐长期使用，升级最省心）

1. 点击本仓库右上角 **Fork**，将 `airnote-app/cloud` 复刻到你的 GitHub 账号下；
2. 登录 Cloudflare 控制台 → **Workers & Pages → 创建（Create）→ 导入现有 Git 仓库**，选择你 Fork 的仓库；
3. 构建命令填 `npm run build`，部署命令填 `npm run deploy`（其余保持默认；`MASTER_KEY` 可不填，首次启动自动生成，Durable Object 会按 `wrangler.jsonc` 自动创建）；
4. **后续升级**：上游发布新版本时，直接在你 Fork 的 GitHub 仓库点击原生 **Sync fork → Update branch**，Workers Builds 即自动构建上线，Durable Object 数据无损保留，也支持保留你自己的代码定制。

#### 路线二：Deploy to Cloudflare 一键部署（3 分钟快速体验）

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

- **首次部署**：若账号还没有 `workers.dev` 子域，wrangler 会提示注册一个，按提示输入名称即可。部署完成后终端会打印实例地址（默认 `https://airnote-cloud.<你的子域>.workers.dev`），打开后创建首位管理员。`MASTER_KEY` 无需设置，首次启动自动生成；Durable Object 会按 `wrangler.jsonc` 自动创建。
- **Worker 名称**：默认 `airnote-cloud`，即地址中的 `<名称>`。如需自定义，请在首次部署前修改 `wrangler.jsonc` 的 `name`，之后保持不变——本机部署以这个字段为准，改名后（包括只在 Cloudflare 面板改名、本地未同步）再次部署会另外创建一个空的新实例。
- **后续升级**：在仓库目录执行下面的命令，Durable Object 数据无损保留：

  ```bash
  git pull && npm install && npm run deploy:cf
  ```

  若你改过 `wrangler.jsonc`（如自定义名称或启用 R2），请改用 `git stash && git pull && git stash pop` 拉取更新；如遇冲突，保留你自己的 `name` 与 `r2_buckets`，其余以上游为准。
- **无浏览器环境或 CI**：跳过 `wrangler login`，改为设置环境变量 `CLOUDFLARE_API_TOKEN`（在 Cloudflare 面板用「编辑 Cloudflare Workers」模板创建）与 `CLOUDFLARE_ACCOUNT_ID`，再执行 `npm run deploy:cf`。

</details>

<details>
<summary><strong>⚙️ Cloudflare 架构、免费额度、安全说明与 NAS 互迁</strong></summary>

- **运行架构**：前端静态资源由 Workers Static Assets 边缘托管；`/api/*` 进入单个 SQLite Durable Object（全部用户、笔记、FTS5 索引与默认附件都存在其中）；多端实时同步走 WebSocket Hibernation（心跳由边缘自动应答，空闲不计时长）。
- **免费额度与限制**：Workers Free 计划无需绑卡，每日 10 万次请求，SQLite Durable Objects 存储账号合计 5 GB（2026-12 在未绑卡免费账号实测：单个实例写入 1.3 GB 正常，Durable Object 单次请求的 CPU 预算足以完成 PBKDF2 登录、Argon2 迁移验签与 20 MB 备份加解密）。附件默认分块存入 Durable Object；如需更大附件空间，可开通 R2（免费 10 GB，需绑卡）并创建存储桶，然后在你仓库的 `wrangler.jsonc` 中加入 `"r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "<存储桶名>" }]`，旧附件仍可正常读取（同步上游时会保留该配置）。
- **主密钥 `MASTER_KEY`（加密 2FA 密钥）**：一键向导中预填为 `auto`（Fork 路线与命令行路线可不填），保持即可——首次启动时自动生成并保存在 Durable Object 中（仅避免明文存储，不隔离整库泄露）。如需自行管理，可替换为 `openssl rand -hex 32` 生成的 64 位十六进制值（命令行路线：在首次打开网页前执行 `npx wrangler secret put MASTER_KEY`）；实例首次启动后**不可更改**，否则会拒绝启动并提示恢复原值。
- **安全差异**：Workers 平台限制 PBKDF2 最多 100,000 次迭代，Cloudflare 实例的密码哈希采用 `PBKDF2-SHA256 (100k)`（Node/Docker 版仍为 Argon2id），两种格式在两端都能验证。
- **在 NAS / Docker 与 Cloudflare 之间迁移**：在「设置 → 导入/导出」中导出 `.airnote` 备份，再导入到全新的目标 AirNote Cloud 实例即可（建议确认目标实例可用后再下线源实例）。未发生用户名冲突时，原账号密码、2FA 与恢复码均可保留使用（NAS 的 Argon2 密码在 Cloudflare 首次登录成功后会自动改存为 PBKDF2）。**同名账号冲突说明**：在「合并导入」模式下，目标端已存在的同名账号会保留目标端原有密码与 2FA，不会覆盖为源端凭据；在「覆盖导入」模式下，若填写的新管理员用户名与备份中的某个账号同名，该账号的密码会更新为新管理员密码，但**原 2FA 会被关闭、TOTP 密钥会被清空且原有恢复码会被删除**，管理员重新登录后需重新绑定 2FA。Cloudflare 实例的附件总量超过单包上限（默认 30 MB）时会自动**分卷导出**（第 1 卷为数据、其余为附件）；从 NAS 迁往 Cloudflare 前，请在 NAS 上点击「分卷导出」。**分卷导入步骤**：在「合并导入」模式下，一次性选中全部分卷即可一次完成导入；在「覆盖导入」模式下，导入第 1 卷替换数据库后会立即要求重新登录并终止后续卷的处理，请**使用新管理员账号重新登录后，再以「合并导入」模式导入其余附件分卷**，以确保附件完整恢复。（注：关于 AirNote Personal——Cloud 导出的 `.airnote` 是包含全部成员笔记与认证信息的**实例级管理员全库备份**，而非单用户导出。Personal 虽可单向导入 Cloud 单文件 `AIRNOTE_ARCHIVE1` 备份，但会将备份中所有成员的笔记与附件合并进单一本地工作区、失去多用户隔离；请仅将单用户 Cloud 实例备份导入 Personal，切勿将多用户实例备份分发给普通成员。目前不支持将 Personal 备份或 Personal 密码加密的 `AIRNOTE_ARCHIVE2` 备份导入 Cloud。）

</details>

<details>
<summary><strong>🐳 Docker Compose、Node.js 本地开发与生产单进程（含管理员初始化与 Nginx 反代）</strong></summary>

#### 环境要求

- Node.js `>= 22.13`（推荐本项目验证环境 **Node.js `v26.13.0`**，原生内置 `node:sqlite`）

#### 1. 安装依赖与配置环境变量

```bash
npm install
cp .env.node.example .env
```

生成生产环境 32 字节加密主密钥（用于 AES-256-GCM 加密用户 TOTP Secret）：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

将输出的 64 位十六进制字符串填入 `.env` 的 `MASTER_KEY=`（开发态若留空将自动在 `data/.master.key` 生成持久化密钥；生产态 `NODE_ENV=production` 强制要求设置 `MASTER_KEY` 或已有 `data/.master.key`）。

#### 2. 初始化首位超级管理员

- **方式一：应用端引导初始化（推荐，开箱即用）**：直接启动服务（本地运行或 Docker 容器启动）后，在浏览器首次打开 AirNote 地址：当检测到系统尚无任何用户时，页面会自动展示 **「初始化超级管理员」** 引导界面，填写管理员账号、显示姓名与密码后即可自动创建管理员并直接登录进入工作台。完成初始化后，该入口将**永久关闭**，系统自动切换为封闭邀请制。
- **方式二：CLI 脚本初始化（适合自动化 / 无界面运维）**：

  ```bash
  npm run init-admin
  ```

  也支持非交互参数方式（生产容器环境可使用 `npm run init-admin:prod`）：

  ```bash
  npm run init-admin -- --username admin@airnote.local --display-name 管理员 --password 'YourStrongPassword!1' --locale zh-CN
  ```

  > 可选 `--locale zh-CN|en` 指定首位管理员的初始界面与欢迎示例笔记本语言（默认 `zh-CN`）。

#### 3. 开发模式运行

```bash
npm run dev
```

- 前端 Vite 开发服务器：`http://localhost:5173`（自动代理 `/api` 至 `http://127.0.0.1:3100`）
- 后端 Hono API 服务：`http://127.0.0.1:3100`

#### 4. 生产单进程部署

```bash
npm run build && npm start
```

生产态单进程同时托管后端 `/api/*` 与前端构建产物 `dist/client`，默认监听 `http://127.0.0.1:3100`（可通过 `.env` 的 `HOST` / `PORT` 调整）。

#### 5. 反向代理 HTTPS 示例（Nginx）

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
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

#### 6. Docker 容器部署

仓库根目录已包含 `Dockerfile` 与通用 [docker-compose.yml](./docker-compose.yml)（默认映射 `3100:3100`，持久化挂载 `./data:/app/data`，支持通过 `AIRNOTE_PORT`、`MASTER_KEY` 等环境变量覆盖）。由于 `docker-compose.yml` 默认以 `NODE_ENV=production` 运行，请确保 `.env` 中已按上方步骤 1 配置好 64 位十六进制 `MASTER_KEY`（仅全新安装时生成；**已有数据库切勿覆盖 `.env` 或更换 `MASTER_KEY`**，否则已开启 2FA 的用户密钥将无法解密）。建议在 `.env` 中持久化设置 `AIRNOTE_PORT=127.0.0.1:3100`（配合 HTTPS 反向代理使用，且可保障公网主机在管理员初始化前与后续升级时始终仅监听本地回环）：

```bash
docker compose up -d --build
```

</details>

<details>
<summary><strong>🖥️ 桌面端打包（Pake / macOS）</strong></summary>

可使用 [deploy/build-desktop-pake.sh](./deploy/build-desktop-pake.sh) 基于 [Pake](https://github.com/tw93/pake)（Tauri 2）将部署好的 AirNote 实例封装为轻量 macOS 桌面应用（`AirNote Cloud.app`，Bundle ID `com.airnote.cloud.desktop`，可与单机版 `AirNote Personal.app` 同机共存不覆盖）：

- **前置依赖**：Node.js `>= 22.12`、Xcode Command Line Tools、Rust/Cargo（`>= 1.85.0`）以及全局 `pake-cli`（`npm install -g pake-cli`）。

```bash
# 指定你的 AirNote 实例地址打包（输出至 dist/desktop/）
AIRNOTE_URL="https://note.example.com" ./deploy/build-desktop-pake.sh
```

脚本会自动将 `public/icon-512.png` 转换为 macOS `.icns` 图标并生成 `.dmg` 安装包（`dist/` 已列入 `.gitignore`）。如需在登录门户提供内部下载，可将生成的 `.dmg` 放到服务端 `./data/releases/AirNote.dmg`（或通过 `.env` 的 `DESKTOP_RELEASE_PATH` / `DESKTOP_DOWNLOAD_URL` 指定）。

</details>

<details>
<summary><strong>💾 数据在线热备份与容灾恢复</strong></summary>

#### 方式一：内置在线热备份命令（推荐，无需停服）

基于 Node.js `node:sqlite` 原生在线备份 API，WAL 模式下可零停机安全生成一致性快照：

```bash
npm run backup
# 或指定输出目录：
npm run backup -- /path/to/backup-dir
```

#### 方式二：使用 `sqlite3` CLI 在线热备份

```bash
sqlite3 data/airnote.db ".backup 'data/backups/airnote-$(date +%Y%m%d-%H%M%S).db'"
```

> **完整容灾提示**：迁移或异地灾备时，请一并备份：
> 1. 数据库快照 `airnote-*.db`
> 2. 隔离附件目录 `data/uploads/`
> 3. `.env` 中的 `MASTER_KEY`（用于解密已开启 2FA 用户的 TOTP 密钥）

</details>

<details>
<summary><strong>🧪 本地调试、测试与质量校验</strong></summary>

```bash
npm run typecheck   # TypeScript 严格类型检查（Node 与 Cloudflare Worker 两套配置）
npm test            # 运行全部认证、2FA、隔离、FTS5、附件与跨运行时适配器自动化测试
npm run test:cf     # 在真实 workerd + SQLite Durable Object 中运行 Cloudflare 测试（需先 npm run build:client）
npm run dev:cf      # 构建前端并以 wrangler dev 本地运行（本地 Durable Object 模拟）
npm run build       # 验证生产态前后端打包构建
```

</details>

## 目录结构

```text
AirNote-Cloud
├── src
│   ├── shared                  # 前后端共享语言注册表、类型契约与 Zod 校验
│   ├── server                  # Hono 后端（兼容 Node.js 与 Cloudflare Workers 双运行时）
│   │   ├── adapters            # Node 与 Cloudflare Durable Object / R2 / WebSocket Hibernation 适配器
│   │   ├── db                  # SQLite 版本化迁移、user_id 隔离封装与双语欢迎页
│   │   ├── middleware          # Session 鉴权、CSRF、安全头与管理员守卫
│   │   ├── realtime            # 运行时无关的实时事件总线接口与 Node/Docker SSE 推送中心
│   │   ├── routes              # 认证、管理、笔记本、分区、页面、搜索与附件路由
│   │   ├── scripts             # init-admin 初始化与在线热备份脚本
│   │   └── security            # 密码哈希、AES-256-GCM、TOTP、FTS5、限流与审计日志
│   └── client                  # React 19 前端
│       ├── api                 # 统一 API 请求层
│       ├── components          # 认证、桌面端、移动端、编辑器、弹窗、搜索、安全与管理后台
│       ├── i18n                # i18next 初始化、本地化时间格式与结构化错误翻译
│       ├── locales             # zh-CN 与 en 多语言词条字典
│       ├── stores              # 工作区状态管理
│       └── styles              # 液态琉璃双主题与响应式样式
├── deploy                      # Pake macOS 桌面端打包脚本
├── docs                        # 需求规格、架构安全、UI/UX 规范与交互原型
├── public                      # 应用图标、Favicon 与 Web Manifest
├── tests                       # Node 与 Cloudflare Workers 自动化测试套件
├── Dockerfile                  # 生产容器镜像构建定义
├── docker-compose.yml          # 开箱即用 Docker Compose 配置
└── wrangler.jsonc              # Cloudflare Workers 与 Durable Objects 配置
```

## 许可证

本项目采用 [GNU AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) 开源许可证。
