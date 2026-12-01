#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$HOME/.local/opt/node-v26.13.0-darwin-arm64/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_DIR="${PROJECT_DIR}/dist/desktop"

AIRNOTE_URL="${AIRNOTE_URL:-https://home.yangyuanping.com:18444}"
APP_NAME="${APP_NAME:-AirNote}"
APP_IDENTIFIER="${APP_IDENTIFIER:-com.airnote.desktop}"
APP_VERSION="${APP_VERSION:-0.1.0}"

if ! command -v pake >/dev/null 2>&1; then
  echo "✖ 未找到 pake 命令，请先执行：npm install -g pake-cli" >&2
  exit 1
fi

if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
  echo "✖ 未找到 Rust/Cargo 工具链，请先安装 rustup 并确保 ~/.cargo/bin 在 PATH 中。" >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"

ICON_SRC="${PROJECT_DIR}/public/icon-512.png"
ICONSET_DIR="${OUT_DIR}/AirNote.iconset"
ICNS_PATH="${OUT_DIR}/AirNote.icns"

if [[ "$(uname -s)" == "Darwin" ]]; then
  rm -rf "${ICONSET_DIR}"
  mkdir -p "${ICONSET_DIR}"
  sips -z 16 16     "${ICON_SRC}" --out "${ICONSET_DIR}/icon_16x16.png" >/dev/null
  sips -z 32 32     "${ICON_SRC}" --out "${ICONSET_DIR}/icon_16x16@2x.png" >/dev/null
  sips -z 32 32     "${ICON_SRC}" --out "${ICONSET_DIR}/icon_32x32.png" >/dev/null
  sips -z 64 64     "${ICON_SRC}" --out "${ICONSET_DIR}/icon_32x32@2x.png" >/dev/null
  sips -z 128 128   "${ICON_SRC}" --out "${ICONSET_DIR}/icon_128x128.png" >/dev/null
  sips -z 256 256   "${ICON_SRC}" --out "${ICONSET_DIR}/icon_128x128@2x.png" >/dev/null
  sips -z 256 256   "${ICON_SRC}" --out "${ICONSET_DIR}/icon_256x256.png" >/dev/null
  sips -z 512 512   "${ICON_SRC}" --out "${ICONSET_DIR}/icon_256x256@2x.png" >/dev/null
  sips -z 512 512   "${ICON_SRC}" --out "${ICONSET_DIR}/icon_512x512.png" >/dev/null
  sips -z 1024 1024 "${ICON_SRC}" --out "${ICONSET_DIR}/icon_512x512@2x.png" >/dev/null
  iconutil -c icns "${ICONSET_DIR}" -o "${ICNS_PATH}"
  rm -rf "${ICONSET_DIR}"
fi

cd "${OUT_DIR}"

echo "=== Building ${APP_NAME} desktop app via Pake ==="
echo "Target URL : ${AIRNOTE_URL}"
echo "Output Dir : ${OUT_DIR}"

EXTRA_ARGS=()
if [[ -f "${ICNS_PATH}" ]]; then
  EXTRA_ARGS+=(--icon "${ICNS_PATH}")
fi

pake "${AIRNOTE_URL}" \
  --name "${APP_NAME}" \
  --title "${APP_NAME}" \
  --identifier "${APP_IDENTIFIER}" \
  --app-version "${APP_VERSION}" \
  --width 1360 \
  --height 860 \
  --min-width 800 \
  --min-height 600 \
  --enable-find \
  "${EXTRA_ARGS[@]}"
