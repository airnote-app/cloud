#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$HOME/.local/opt/node-v26.13.0-darwin-arm64/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

BUMP="patch"
SKIP_DEPLOY=false
SKIP_PAKE=false
NO_BUMP=false

for arg in "$@"; do
  case "${arg}" in
    patch|minor|major)
      BUMP="${arg}"
      ;;
    --skip-deploy)
      SKIP_DEPLOY=true
      ;;
    --skip-pake)
      SKIP_PAKE=true
      ;;
    --no-bump)
      NO_BUMP=true
      ;;
    -h|--help)
      cat <<'EOF'
Usage: bash deploy/release.sh [patch|minor|major] [--skip-deploy] [--skip-pake] [--no-bump]

Options:
  patch | minor | major   Semantic version bump level (default: patch)
  --skip-deploy           Skip deploying web app to NAS
  --skip-pake             Skip building Pake macOS desktop app
  --no-bump               Reuse current package.json version without incrementing
EOF
      exit 0
      ;;
    *)
      echo "✖ 未知参数: ${arg}（使用 --help 查看用法）" >&2
      exit 1
      ;;
  esac
done

cd "${PROJECT_DIR}"

OLD_VERSION="$(node -p "require('./package.json').version")"

if [[ "${NO_BUMP}" == false ]]; then
  echo "=== 1. 自动递增版本号 (${BUMP}) ==="
  npm version "${BUMP}" --no-git-tag-version >/dev/null
  NEW_VERSION="$(node -p "require('./package.json').version")"
  echo "Version bumped: v${OLD_VERSION} -> v${NEW_VERSION}"
else
  NEW_VERSION="${OLD_VERSION}"
  echo "=== 1. 保持当前版本号 v${NEW_VERSION} ==="
fi

echo "=== 2. 执行类型检查与全量自动化测试 ==="
npm run typecheck
npm test

if [[ "${SKIP_DEPLOY}" == false ]]; then
  echo "=== 3. 部署网站版 v${NEW_VERSION} 至 NAS ==="
  bash "${SCRIPT_DIR}/sync_to_nas.sh"
else
  echo "=== 3. 已跳过 NAS 网站版部署 (--skip-deploy) ==="
fi

if [[ "${SKIP_PAKE}" == false ]]; then
  echo "=== 4. 打包 Pake 桌面客户端 v${NEW_VERSION} ==="
  bash "${SCRIPT_DIR}/build-desktop-pake.sh"
  if [[ "${SKIP_DEPLOY}" == false ]]; then
    echo "=== 5. 上传桌面客户端 v${NEW_VERSION} 至 NAS ==="
    bash "${SCRIPT_DIR}/upload_desktop_to_nas.sh"
  fi
else
  echo "=== 4. 已跳过 Pake 桌面端打包 (--skip-pake) ==="
fi

echo ""
echo "✔ AirNote v${NEW_VERSION} 发布流程已全部完成！"
if [[ "${SKIP_DEPLOY}" == false ]]; then
  echo "  - 线上网站版: https://home.yangyuanping.com:18444"
fi
if [[ "${SKIP_PAKE}" == false ]]; then
  echo "  - 桌面安装包: ${PROJECT_DIR}/dist/desktop/AirNote.dmg"
  if [[ "${SKIP_DEPLOY}" == false ]]; then
    echo "  - 线上客户端下载: https://home.yangyuanping.com:18444/api/portal/desktop-client"
  fi
fi
echo "  - 提示: 如需同步仓库记录，可执行 git add package.json package-lock.json && git commit -m \"chore(release): v${NEW_VERSION}\" && git push"
