#!/usr/bin/env bash
set -euo pipefail

APP_SLUG="airnote"
NAS_DIR="/volume1/docker/${APP_SLUG}"
DOMAIN="home.yangyuanping.com"
PUB_PORT="18444"
SSH_CFG="/Users/patrick/Projects/本地网络及设备管理/config/ssh_config"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
DMG_PATH="${1:-${PROJECT_DIR}/dist/desktop/AirNote.dmg}"

if [[ ! -f "${DMG_PATH}" ]]; then
  echo "✖ 未找到桌面客户端安装包: ${DMG_PATH}" >&2
  echo "  请先执行: bash deploy/build-desktop-pake.sh" >&2
  exit 1
fi

DMG_SIZE="$(stat -f%z "${DMG_PATH}" 2>/dev/null || stat -c%s "${DMG_PATH}")"
echo "=== 1. Uploading AirNote.dmg (${DMG_SIZE} bytes) to NAS via SSH stdin ==="
ssh -F "${SSH_CFG}" nas "cat > /tmp/${APP_SLUG}-desktop.dmg" < "${DMG_PATH}"

echo "=== 2. Installing AirNote.dmg into ${NAS_DIR}/data/releases/ ==="
PASS="$(security find-generic-password -s dsh-nas-sudo -a patrick -w)"
printf '%s\n' "${PASS}" | ssh -F "${SSH_CFG}" nas 'sudo -S -p "" bash -c '\''
set -euo pipefail
NAS_DIR="/volume1/docker/airnote"
mkdir -p "${NAS_DIR}/data/releases"
mv -f /tmp/airnote-desktop.dmg "${NAS_DIR}/data/releases/AirNote.dmg"
chmod 755 "${NAS_DIR}/data/releases"
chmod 644 "${NAS_DIR}/data/releases/AirNote.dmg"
ls -lh "${NAS_DIR}/data/releases/AirNote.dmg"
echo -n "LAN_PORTAL_API="
curl -fsS "http://127.0.0.1:8843/api/portal"
echo ""
'\'''

echo "=== 3. Verifying public HTTPS portal download metadata ==="
curl -fsS -m 10 "https://${DOMAIN}:${PUB_PORT}/api/portal" || echo "PUBLIC_PORTAL=UNREACHABLE"
echo ""
echo "✔ 桌面客户端安装包已上传至 NAS 并生效！"
