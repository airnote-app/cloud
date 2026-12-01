#!/usr/bin/env bash
set -euo pipefail

APP_SLUG="airnote"
NAS_DIR="/volume1/docker/${APP_SLUG}"
LAN_PORT="8843"
PUB_PORT="18444"
DOMAIN="home.yangyuanping.com"
SSH_CFG="/Users/patrick/Projects/本地网络及设备管理/config/ssh_config"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TAR_PATH="/tmp/${APP_SLUG}-deploy.tar.gz"

cleanup() {
  rm -f "${TAR_PATH}"
}
trap cleanup EXIT

echo "=== 1. Packing clean source archive (excluding data/, node_modules/, .env) ==="
COPYFILE_DISABLE=1 tar -czf "${TAR_PATH}" \
  -C "${PROJECT_DIR}" \
  Dockerfile \
  .dockerignore \
  package.json \
  package-lock.json \
  tsconfig.json \
  tsconfig.server.json \
  vite.config.ts \
  index.html \
  public \
  src

echo "=== 2. Uploading archive & docker-compose.yml to NAS via SSH stdin ==="
ssh -F "${SSH_CFG}" nas "cat > /tmp/${APP_SLUG}-deploy.tar.gz" < "${TAR_PATH}"
ssh -F "${SSH_CFG}" nas "cat > /tmp/${APP_SLUG}-docker-compose.yml" < "${SCRIPT_DIR}/docker-compose.yml"

echo "=== 3. Extracting, preserving data/, building & starting container on NAS ==="
PASS="$(security find-generic-password -s dsh-nas-sudo -a patrick -w)"
printf '%s\n' "${PASS}" | ssh -F "${SSH_CFG}" nas 'sudo -S -p "" bash -c '\''
set -euo pipefail
export PATH=/usr/syno/bin:/usr/local/bin:/usr/bin:/bin:/sbin:/usr/sbin

NAS_DIR="/volume1/docker/airnote"
mkdir -p "${NAS_DIR}/app" "${NAS_DIR}/data/uploads" "${NAS_DIR}/data/backups"

# Generate an independent 32-byte MASTER_KEY once (never overwritten on updates)
if [[ ! -f "${NAS_DIR}/data/.master.key" ]]; then
  umask 077
  openssl rand -hex 32 > "${NAS_DIR}/data/.master.key"
  chmod 600 "${NAS_DIR}/data/.master.key"
  echo "Generated new MASTER_KEY at ${NAS_DIR}/data/.master.key (mode 600)"
fi

# Refresh app source & compose without touching data/
rm -rf "${NAS_DIR}/app"
mkdir -p "${NAS_DIR}/app"
tar -xzf /tmp/airnote-deploy.tar.gz -C "${NAS_DIR}/app"
mv /tmp/airnote-docker-compose.yml "${NAS_DIR}/docker-compose.yml"
rm -f /tmp/airnote-deploy.tar.gz

chmod -R a+rX "${NAS_DIR}/app"
chmod 644 "${NAS_DIR}/docker-compose.yml"

cd "${NAS_DIR}"
docker compose up -d --build
docker image prune -f >/dev/null 2>&1 || true

echo "=== Waiting for AirNote health check ==="
for i in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:8843/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

docker ps --filter "name=airnote-app" --format "{{.Names}} | {{.Status}} | {{.Ports}}"
echo -n "LAN_HEALTH_HTTP="
curl -sS -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8843/api/health"
echo -n "LAN_ROOT_HTTP="
curl -sS -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8843/"
'\'''

echo "=== 4. Checking public HTTPS endpoint (if configured) ==="
curl -sS -m 10 -o /dev/null \
  -w "PUBLIC_HTTPS=%{http_code} SSL_VERIFY=%{ssl_verify_result}\n" \
  "https://${DOMAIN}:${PUB_PORT}/api/health" || echo "PUBLIC_HTTPS=NOT_YET_CONFIGURED"
