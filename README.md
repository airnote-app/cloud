<div align="center">
  <img src="public/icon-512.png" width="80" alt="AirNote Cloud Logo" />
  <h1>AirNote Cloud</h1>
  <p><strong>A lightweight, private, self-hosted structured notebook for individuals and invite-only small teams.</strong></p>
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
    <a href="https://ainote.uk/en/cloud/">Website</a> ·
    <a href="https://ainote.uk/en/deploy/cloudflare/">Cloudflare Guide</a> ·
    <a href="https://ainote.uk/en/compare/">Compare</a> ·
    <strong>English</strong> | <a href="./README-zh.md">简体中文</a>
  </p>
</div>

## Overview

**AirNote Cloud** is a self-hosted, OneNote-style three-level structured notebook (`Notebook → Section → Page / Subpage`) designed for personal use and invite-only small teams. It runs as a single-process Node.js + SQLite service on Docker, NAS, or VPS, or completely serverless on the free Cloudflare Workers tier — with strict per-user data isolation, optional TOTP two-factor authentication (2FA), and a translucent glass-style UI.

### AirNote Family

| Edition | Repository | Positioning |
| :--- | :--- | :--- |
| **AirNote Cloud** *(this repo)* | [airnote-app/cloud](https://github.com/airnote-app/cloud) | Self-hosted web app (Cloudflare Workers / Docker / Node.js) + optional Pake macOS desktop wrapper (`AirNote Cloud.app`) |
| **AirNote Personal** | [airnote-app/personal](https://github.com/airnote-app/personal) | 100% offline macOS desktop app with local SQLite, Touch ID app lock, and one-way import of single-file, single-user `.airnote` backups from Cloud |
| **Official Website** | [airnote-app/site](https://github.com/airnote-app/site) | Product overview, interactive previews, edition picker, and guides at [ainote.uk](https://ainote.uk/en/) |

## Preview

| Desktop Workspace (Light Theme) | Mobile 4-Level Navigation |
| :---: | :---: |
| ![AirNote Cloud Desktop Preview](./docs/assets/preview-desktop.png) | ![AirNote Cloud Mobile Preview](./docs/assets/preview-mobile.png) |

> Full product specifications, architecture decisions, and interactive UI prototype are available in [docs/README.md](./docs/README.md).

## Features

- **🗂️ OneNote-Style 3-Level Hierarchy**: Organize notes into `Notebooks → Color-coded Sections → Pages / Subpages`, with starred pinning, collapsible subpages, cross-section moves, drag-and-drop / keyboard reordering, and soft-delete Trash (restore, permanently delete, or empty).
- **✍️ TipTap Rich Text & Isolated Attachments**: Headings (H1–H3), bold/italic/underline/strikethrough/highlight, task lists, glass callout cards, syntax-highlighted code blocks, tables, dividers, `/` slash menu, Markdown paste rendering, mouse-resizable images, clipboard screenshot paste/upload, per-user isolated upload directories (`data/uploads/<user_id>/`), and XSS-safe download headers.
- **🔍 SQLite WAL + FTS5 Full-Text Search**: Millisecond bilingual (English & Chinese) full-text search with highlighted snippets via `⌘K` on desktop or the top-right search button on mobile, strictly scoped by `user_id`.
- **🔐 Invite-Only Access & Optional 2FA**: Self-registration is disabled; passwords use Argon2id on Node/Docker (PBKDF2-SHA256 on Workers); users can opt into RFC 6238 TOTP (Google / Microsoft Authenticator compatible, QR code, Base32 copy, `otpauth://` link, ±30 s window, replay protection, and 8 single-use recovery codes) with dual IP + account brute-force rate limiting.
- **🛡️ Privacy-Focused Admin Console**: Accessible only to `admin` for creating members (with generated strong initial passwords), enabling/disabling accounts (immediately revoking active sessions), resetting passwords, unbinding 2FA, and viewing paginated audit logs. The member-management UI provides no interface to browse or read individual users’ notes (instance-wide `.airnote` backup export/import remains available to administrators for disaster recovery and migration).
- **☁️ Flexible Self-Hosting & Instance Migration**: Deploy for free on Cloudflare Workers (SQLite Durable Objects + WebSocket Hibernation), Docker Compose, Synology NAS, or a single Node.js process, and migrate between Cloud instances via `.airnote` backups (with automatic multi-volume splitting).
- **🎨 Adaptive UI & Bilingual Support**: `Light / Dark / System` themes with `Vivid / Soft` glow modes; real-time Simplified Chinese (`zh-CN`) and English (`en`) switching synced per account; floating three-pane desktop layout with focus mode and clean 4-level mobile drill-down (`Notebooks → Sections → Pages → Editor`).
- **🖥️ Optional macOS Desktop Wrapper**: Package your deployed instance into a lightweight `AirNote Cloud.app` (`com.airnote.cloud.desktop`) using Pake (Tauri 2) that coexists cleanly alongside `AirNote Personal.app`.

## Tech Stack

- **Frontend**: [React 19](https://react.dev/) · [Vite 6](https://vite.dev/) · [Tailwind CSS v4](https://tailwindcss.com/) · [TipTap 3](https://tiptap.dev/) · [i18next](https://www.i18next.com/)
- **Backend**: [Hono](https://hono.dev/) · [Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html) (SQLite WAL + FTS5) · [Zod](https://zod.dev/) · [Argon2](https://github.com/ranisalt/node-argon2)
- **Cloudflare Edge**: [Cloudflare Workers](https://developers.cloudflare.com/workers/) · [SQLite Durable Objects](https://developers.cloudflare.com/durable-objects/) · [WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) · [Cloudflare R2](https://developers.cloudflare.com/r2/) *(optional)*

## Quick Start & Deployment

Choose the deployment method that fits your environment:

| Method | Best For | Requirements | Upgrades |
| :--- | :--- | :--- | :--- |
| **Cloudflare: Fork & Import** *(Recommended)* | Long-term serverless hosting with effortless upgrades | GitHub & Cloudflare account (no card required) | Click **Sync fork** on GitHub; Workers Builds auto-redeploys |
| **Cloudflare: One-Click Deploy** | Trying it live in 3 minutes | GitHub & Cloudflare account | Add sync workflow once, then trigger via GitHub Actions |
| **Cloudflare: Local CLI (`wrangler`)** | CLI users or no GitHub authorization | Local Node.js `>= 22.13` & Git | Run `git pull && npm install && npm run deploy:cf` |
| **Docker Compose (NAS / VPS)** | Self-hosting on Synology NAS, home server, or VPS | Docker & Docker Compose | `git pull && docker compose up -d --build` |
| **Node.js Single Process** | Local development or bare-metal deployment | Node.js `>= 22.13` (verified on `v26.13.0`) | `git pull && npm install && npm run build && npm start` |

### One-Click Cloudflare Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/airnote-app/cloud)

### Fastest Docker Start (Fresh Installation)

> **Security note before first launch**: Until you create the first super admin, anyone who can reach port `3100` can claim the administrator account via `/api/auth/setup`. The command below persists `AIRNOTE_PORT=127.0.0.1:3100` in `.env` so initial onboarding — and future `docker compose up -d --build` upgrades — stay bound to loopback (`127.0.0.1:3100`). On a VPS, complete onboarding over an SSH tunnel or an access-restricted reverse proxy (or initialize the admin via CLI first) before exposing a public HTTPS reverse proxy. Keep the exact same `MASTER_KEY` in `.env` (or your secret store) across container recreations and upgrades — changing it makes existing 2FA secrets unreadable.

```bash
git clone https://github.com/airnote-app/cloud.git && cd cloud
# Fresh installation only: reuse exported MASTER_KEY or generate a 64-char hex key,
# and persist MASTER_KEY + loopback-only AIRNOTE_PORT in .env (0600; skips if .env exists)
test -f .env || { KEY="${MASTER_KEY:-$(openssl rand -hex 32)}" && (umask 077 && grep -vE '^(MASTER_KEY|AIRNOTE_PORT)=' .env.node.example > .env && printf 'MASTER_KEY=%s\nAIRNOTE_PORT=127.0.0.1:3100\n' "$KEY" >> .env); }
AIRNOTE_PORT=127.0.0.1:3100 docker compose up -d --build
```

Open `http://localhost:3100` in your browser (or via SSH port forwarding on a remote host) to complete the guided **Initialize Super Admin** onboarding. Once created, public onboarding permanently closes and switches to invite-only mode. Before publishing behind an HTTPS reverse proxy (see the Nginx example below), ensure the proxy overwrites and forwards `X-Forwarded-For` / `X-Forwarded-Proto`, keep `AIRNOTE_PORT=127.0.0.1:3100` in `.env` (without an overriding shell `AIRNOTE_PORT`), set `TRUST_PROXY=true` and `COOKIE_SECURE=auto` (or `true`) in `.env`, and recreate the container (`docker compose up -d`) so `Secure` cookies and per-client IP rate limiting work properly. *(Keep `TRUST_PROXY=false` if accessing directly over LAN without a trusted proxy.)*

<details>
<summary><strong>☁️ Cloudflare Workers Deployment Guides (All 3 Routes)</strong></summary>

All three routes deploy the exact same `wrangler.jsonc` via `wrangler deploy` and produce an identical HTTPS instance (`https://<name>.<subdomain>.workers.dev`). They only differ in where builds run and how upgrades are triggered.

#### Route 1: Fork & Import into Cloudflare (Recommended)

1. Click **Fork** in the top-right corner of this repository to fork `airnote-app/cloud` to your GitHub account.
2. In the Cloudflare dashboard, go to **Workers & Pages → Create → Import an existing Git repository** and select your fork.
3. Set Build command to `npm run build` and Deploy command to `npm run deploy` (keep everything else default; `MASTER_KEY` can be left unset and will auto-generate on first start; the Durable Object is created automatically from `wrangler.jsonc`).
4. **Upgrading**: When a new release is published upstream, click **Sync fork → Update branch** on your GitHub fork. Workers Builds automatically redeploys with Durable Object data intact and preserves your own customizations.

#### Route 2: Deploy to Cloudflare Button (3-Minute Setup)

Click the **Deploy to Cloudflare** button above and authorize GitHub. The wizard pre-fills `npm run build` and `npm run deploy` from `package.json`.

- **Difference from Fork**: The one-click button creates a **standalone repository** in your GitHub account (not a Fork, so there is no native `Sync fork` button), and platform limits omit `.github/`.
- **Upgrading**: Before your first upgrade, add the sync workflow once: open your repository → **Add file → Create new file**, name it `.github/workflows/sync-upstream.yml`, copy the contents from upstream [sync-upstream.yml](https://github.com/airnote-app/cloud/blob/main/.github/workflows/sync-upstream.yml), and commit to `main`. For each future upgrade, run **Actions → Sync Upstream AirNote Cloud → Run workflow**. It mirrors upstream code while preserving your `name`, R2 bindings, and variables in `wrangler.jsonc`, and Workers Builds redeploys automatically. *(Note: custom code edits are overwritten; if upstream updates `.github/workflows/`, update those files manually.)*
- **Troubleshooting an empty repo or `Cloning repository` build failure**: Usually Cloudflare’s GitHub App lacks write access to newly created repos. Go to GitHub **Settings → Applications → Installed GitHub Apps → Cloudflare Workers and Pages → Configure**, grant access to **All repositories** (and accept pending permission updates), or uncheck private repo creation in the wizard; then delete the empty repo and Worker and click the button again.

#### Route 3: Local CLI (`wrangler`, No GitHub Account Needed)

Requires only local Node.js `>= 22.13` and Git:

```bash
git clone https://github.com/airnote-app/cloud.git && cd cloud
npm install
npx wrangler login     # Authenticate wrangler with Cloudflare in your browser
npm run deploy:cf      # Build frontend and deploy to your Cloudflare account
```

- **First deploy**: If your account does not yet have a `workers.dev` subdomain, wrangler will prompt you to register one. Once complete, open the printed URL (default `https://airnote-cloud.<subdomain>.workers.dev`) to create the first admin. `MASTER_KEY` auto-generates on first start and the Durable Object is provisioned automatically.
- **Worker name**: Defaults to `airnote-cloud`. To customize it, edit `name` in `wrangler.jsonc` *before* your first deploy and keep it unchanged afterward — changing `name` later (or renaming only in the dashboard without syncing locally) deploys a separate empty instance.
- **Upgrading** (Durable Object data is preserved):

  ```bash
  git pull && npm install && npm run deploy:cf
  ```

  If you edited `wrangler.jsonc` (e.g., custom `name` or R2 bucket), use `git stash && git pull && git stash pop` and keep your `name` and `r2_buckets` if conflicts occur.
- **Headless / CI environments**: Skip `wrangler login`, set `CLOUDFLARE_API_TOKEN` (created with the *Edit Cloudflare Workers* template) and `CLOUDFLARE_ACCOUNT_ID`, then run `npm run deploy:cf`.

</details>

<details>
<summary><strong>⚙️ Cloudflare Architecture, Free Quotas, Security & NAS Migration</strong></summary>

- **Architecture**: Frontend static assets are served from the edge via Workers Static Assets; `/api/*` routes into a single SQLite Durable Object (holding all users, notes, FTS5 index, and default attachments); real-time multi-device sync runs over WebSocket Hibernation (edge-handled heartbeats consume zero idle duration).
- **Free Tier & Storage**: Works on the Workers Free plan with no credit card required — 100,000 requests/day and 5 GB total SQLite Durable Objects storage per account (verified on an unbilled free account with 1.3 GB written to a single instance, and sufficient per-request CPU budget for PBKDF2 login, Argon2 migration verification, and 20 MB backup encryption/decryption). Attachments are chunked inside the Durable Object by default; for larger storage, enable Cloudflare R2 (10 GB free, credit card required), create a bucket, and add `"r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "<bucket-name>" }]` to `wrangler.jsonc` (existing attachments remain readable and the binding is preserved on upstream sync).
- **Master Key (`MASTER_KEY`)**: Encrypts user 2FA TOTP secrets. Pre-filled as `auto` in the one-click wizard (optional in Fork/CLI routes), which generates and persists a key inside the Durable Object on first start. To manage it yourself, generate a 64-char hex key via `openssl rand -hex 32` (CLI route: run `npx wrangler secret put MASTER_KEY` before opening the app). **Do not change `MASTER_KEY` after first launch**, or startup will refuse to proceed until the original value is restored.
- **Password Hash Difference**: Because Workers caps Web Crypto PBKDF2 at 100,000 iterations, Cloudflare instances hash new passwords with `PBKDF2-SHA256 (100k)` while Node/Docker instances use `Argon2id`. Both runtimes verify both formats.
- **Migrating Between NAS / Docker and Cloudflare**: Export a `.airnote` backup under **Settings → Import / Export** and import it into a fresh target AirNote Cloud instance (verify the migrated instance before retiring the source). Imported users retain their source passwords, 2FA, and recovery codes when no username collision occurs (Argon2 hashes from NAS automatically upgrade to PBKDF2 on first successful Cloudflare login). Note how username collisions behave: in **Merge** mode, existing destination accounts with the same username keep their destination credentials/2FA rather than importing the source account’s credentials; in **Overwrite** mode, if the replacement administrator username matches an imported user, that account’s password is updated to the new admin password while **its 2FA is disabled, its TOTP secret is cleared, and its recovery codes are deleted** — the administrator must re-enroll 2FA after signing in. When total attachments exceed the per-volume limit (default 30 MB), Cloudflare automatically exports **split volumes** (volume 1 for data, remaining volumes for attachments); when migrating from NAS to Cloudflare, use **Split export** on NAS. For split-volume imports: in **Merge** mode, select all volume files together to import in one pass; in **Overwrite** mode, importing volume 1 replaces the database and immediately requires signing back in before remaining files are processed — **sign back in with the new administrator account, then import the remaining attachment volumes in Merge mode** so all attachments are restored. *(Note on AirNote Personal: Cloud’s `.airnote` export is an **instance-wide administrator backup** containing every user’s notes and authentication material, not a per-user export. AirNote Personal can import single-file `AIRNOTE_ARCHIVE1` exports from Cloud, but assigns all imported notes and attachments to its single local user — removing multi-user isolation. Only import single-user Cloud backups into Personal, and never distribute a multi-user instance backup to individual members. Importing Personal backups — including password-protected `AIRNOTE_ARCHIVE2` files — into Cloud is not currently supported.)*

</details>

<details>
<summary><strong>🐳 Docker Compose, Node.js Setup, Admin Init & Nginx HTTPS Proxy</strong></summary>

#### Prerequisites

- Node.js `>= 22.13` (verified on **Node.js `v26.13.0`** with built-in `node:sqlite`)

#### 1. Install Dependencies & Configure Environment

```bash
npm install
cp .env.node.example .env
```

Generate a 32-byte encryption master key (for AES-256-GCM encryption of TOTP secrets):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Paste the 64-character hex string into `MASTER_KEY=` in `.env` (in development, leaving it empty auto-generates a persistent key at `data/.master.key`; in production with `NODE_ENV=production`, either `MASTER_KEY` or an existing `data/.master.key` is required).

#### 2. Initialize the First Super Admin

- **Option A — Web Onboarding (Recommended)**: Start the app (locally or via Docker) and open it in a browser. When zero users exist, AirNote automatically shows the **Initialize Super Admin** screen. Submitting creates the admin, signs you in, and permanently locks onboarding to enforce invite-only access.
- **Option B — CLI Script (Headless / Automation)**:

  ```bash
  npm run init-admin
  ```

  Non-interactive mode (use `npm run init-admin:prod` in production containers):

  ```bash
  npm run init-admin -- --username admin@airnote.local --display-name Admin --password 'YourStrongPassword!1' --locale en
  ```

  *(Optional `--locale zh-CN|en` sets the initial UI language and welcome notebook language.)*

#### 3. Development Mode

```bash
npm run dev
```

- Vite dev server: `http://localhost:5173` (proxies `/api` to `http://127.0.0.1:3100`)
- Hono API server: `http://127.0.0.1:3100`

#### 4. Production Single Process

```bash
npm run build && npm start
```

Serves both `/api/*` and built frontend assets (`dist/client`) from one process, listening on `http://127.0.0.1:3100` by default (configurable via `HOST` and `PORT` in `.env`).

#### 5. Nginx HTTPS Reverse Proxy Example

When serving behind an HTTPS reverse proxy, set `TRUST_PROXY=true` and `COOKIE_SECURE=auto` (or `true`) in `.env`:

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

#### 6. Docker Compose

The repository includes `Dockerfile` and [docker-compose.yml](./docker-compose.yml) (default port mapping `3100:3100`, persistent volume `./data:/app/data`, customizable via `AIRNOTE_PORT`, `MASTER_KEY`, etc.). Because `docker-compose.yml` runs with `NODE_ENV=production`, make sure `.env` already has a 64-character hex `MASTER_KEY` configured (from Step 1 above for a fresh installation — **never overwrite an existing `.env` or change `MASTER_KEY` on an existing database**, or existing users’ encrypted 2FA secrets will become unreadable). Persist `AIRNOTE_PORT=127.0.0.1:3100` in `.env` (recommended behind an HTTPS reverse proxy and required on public hosts until admin onboarding completes) so upgrades retain the loopback binding:

```bash
docker compose up -d --build
```

</details>

<details>
<summary><strong>🖥️ macOS Desktop Packaging (Pake / Tauri 2)</strong></summary>

Use [deploy/build-desktop-pake.sh](./deploy/build-desktop-pake.sh) with [Pake](https://github.com/tw93/pake) (Tauri 2) to wrap your deployed AirNote Cloud instance as a lightweight macOS app (`AirNote Cloud.app`, Bundle ID `com.airnote.cloud.desktop`), which coexists alongside `AirNote Personal.app`:

- **Prerequisites**: Node.js `>= 22.12`, Xcode Command Line Tools, Rust/Cargo (`>= 1.85.0`), and global `pake-cli` (`npm install -g pake-cli`).

```bash
# Build a macOS .dmg pointing to your instance (outputs to dist/desktop/)
AIRNOTE_URL="https://note.example.com" ./deploy/build-desktop-pake.sh
```

The script automatically converts `public/icon-512.png` to `.icns` and produces a `.dmg` installer (`dist/` is gitignored). To expose the installer on your login portal, place the `.dmg` at `./data/releases/AirNote.dmg` (or configure `DESKTOP_RELEASE_PATH` / `DESKTOP_DOWNLOAD_URL` in `.env`).

</details>

<details>
<summary><strong>💾 Online Hot Backups & Disaster Recovery</strong></summary>

#### Option 1: Built-in Online Hot Backup (Recommended, Zero Downtime)

Uses Node.js `node:sqlite` native online backup API to create consistent snapshots while WAL mode is live:

```bash
npm run backup
# Or specify a custom output directory:
npm run backup -- /path/to/backup-dir
```

#### Option 2: `sqlite3` CLI Hot Backup

```bash
sqlite3 data/airnote.db ".backup 'data/backups/airnote-$(date +%Y%m%d-%H%M%S).db'"
```

> **Full Disaster Recovery Checklist**: When migrating or backing up off-site, always include all three items:
> 1. Database snapshot `airnote-*.db`
> 2. Isolated attachment directory `data/uploads/`
> 3. `MASTER_KEY` from `.env` (required to decrypt 2FA TOTP secrets)

</details>

<details>
<summary><strong>🧪 Local Cloudflare Debugging, Tests & Quality Checks</strong></summary>

```bash
npm run typecheck   # Strict TypeScript checks (both Node and Cloudflare Worker configs)
npm test            # Automated tests for auth, 2FA, isolation, FTS5, attachments & adapters
npm run test:cf     # Run Cloudflare tests inside real workerd + SQLite Durable Object (run npm run build:client first)
npm run dev:cf      # Build frontend and run locally via wrangler dev (local Durable Object emulation)
npm run build       # Verify full production frontend + backend build
```

</details>

## Project Structure

```text
AirNote-Cloud
├── src
│   ├── shared                  # Shared language registry, contracts & Zod schemas
│   ├── server                  # Hono backend (Node.js & Cloudflare Workers dual runtime)
│   │   ├── adapters            # Node & Cloudflare Durable Object / R2 / WebSocket Hibernation adapters
│   │   ├── db                  # SQLite schema migrations, user-scoped queries & welcome seeds
│   │   ├── middleware          # Session auth, CSRF, security headers & admin guards
│   │   ├── realtime            # Runtime-agnostic realtime event bus & Node/Docker SSE hub
│   │   ├── routes              # Auth, admin, notebooks, sections, pages, search & attachments
│   │   ├── scripts             # init-admin & online hot backup scripts
│   │   └── security            # Password hashing, AES-256-GCM, TOTP, FTS5, rate limits & audit
│   └── client                  # React 19 frontend
│       ├── api                 # Unified API client
│       ├── components          # Auth, desktop, mobile, editor, modals, search, security & admin
│       ├── i18n                # i18next initialization, formatters & error code translator
│       ├── locales             # zh-CN & en translation dictionaries
│       ├── stores              # Workspace state management
│       └── styles              # Translucent glass themes & responsive styles
├── deploy                      # Pake macOS desktop packaging script
├── docs                        # PRD, architecture/security specs, UI/UX specs & prototype
├── public                      # App icons, favicons & web manifest
├── tests                       # Automated Node & Cloudflare Workers test suites
├── Dockerfile                  # Production container image definition
├── docker-compose.yml          # Ready-to-use Docker Compose setup
└── wrangler.jsonc              # Cloudflare Workers & Durable Objects configuration
```

## License

This project is licensed under the [GNU AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html) license.
