#!/usr/bin/env bash
#
# 滚动重启零 5xx 验证（#358）
#
# 在本地 Docker 启动完整链路——PostgreSQL、Redis、两个 API 槽位（api-blue /
# api-green）+ nginx web 镜像——持续从 web 入口（/api/health/live）发请求，
# 同时依次优雅停止并重启两个 API 容器，断言整个滚动窗口内没有任何 5xx
# 或连接错误（429 为 API 限流，单独计数，不算失败）。
#
# 用法：
#   bash scripts/rolling-restart-check.sh              # 首次自动构建 4 个镜像
#   bash scripts/rolling-restart-check.sh --no-build   # 复用本地镜像（先跑过 docker-smoke 最快）
#
# 环境变量：
#   ROLLING_API_IMAGE / ROLLING_WEB_IMAGE / ROLLING_MIGRATE_IMAGE / ROLLING_SEED_IMAGE
#       默认复用 docker-smoke 的镜像 tag：uniplate-admin-api:smoke、
#       uniplate-admin-web:smoke、uniplate-admin-api-migrate:smoke、
#       uniplate-admin-api-seed:smoke
#   ROLLING_API_BLUE_PORT / ROLLING_API_GREEN_PORT / ROLLING_WEB_PORT
#       宿主回环端口，默认 18090 / 18091 / 18092
#   ROLLING_HEALTH_TIMEOUT   每个槽位重启后等待 /health/ready 的秒数（默认 40）
#   ROLLOUT_SETTLE_SECONDS   槽位就绪后等待 nginx 被动摘除期结束的秒数（默认 6）
#   ROLLING_PROBE_INTERVAL_MS  压测请求间隔毫秒（默认 40）
set -euo pipefail

cd "$(dirname "$0")/.."

API_TAG="${ROLLING_API_IMAGE:-uniplate-admin-api:smoke}"
WEB_TAG="${ROLLING_WEB_IMAGE:-uniplate-admin-web:smoke}"
MIGRATE_TAG="${ROLLING_MIGRATE_IMAGE:-uniplate-admin-api-migrate:smoke}"
SEED_TAG="${ROLLING_SEED_IMAGE:-uniplate-admin-api-seed:smoke}"
BLUE_PORT="${ROLLING_API_BLUE_PORT:-18090}"
GREEN_PORT="${ROLLING_API_GREEN_PORT:-18091}"
WEB_PORT="${ROLLING_WEB_PORT:-18092}"
HEALTH_TIMEOUT="${ROLLING_HEALTH_TIMEOUT:-40}"
SETTLE_SECONDS="${ROLLOUT_SETTLE_SECONDS:-6}"
PROBE_INTERVAL_MS="${ROLLING_PROBE_INTERVAL_MS:-40}"

CORS_ORIGIN="${ROLLING_CORS_ORIGIN:-https://admin.example.com}"
JWT_SECRET="${ROLLING_JWT_SECRET:-0123456789abcdef0123456789abcdef}"
DB_PASSWORD="${ROLLING_DB_PASSWORD:-rolling-db-pass-9f2c7e}"
ADMIN_PASSWORD="${ROLLING_ADMIN_PASSWORD:-Rolling-Admin-9f2c7e}"

NETWORK="uniplate-rolling-net"
PG_NAME="uniplate-rolling-pg"
REDIS_NAME="uniplate-rolling-redis"
BLUE_NAME="uniplate-rolling-api-blue"
GREEN_NAME="uniplate-rolling-api-green"
WEB_NAME="uniplate-rolling-web"

# 依赖服务镜像：与 docker-compose.yml / docker-smoke.sh 保持同一 tag 与 digest
PG_IMAGE="postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6"
REDIS_IMAGE="redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"

DATABASE_URL="postgresql://user:${DB_PASSWORD}@${PG_NAME}:5432/uniplate"
REDIS_URL="redis://${REDIS_NAME}:6379"

TMP_DIR="$(mktemp -d)"
PROBE_STOP="${TMP_DIR}/probe.stop"
PROBE_OUT="${TMP_DIR}/probe.json"
PROBE_ERR="${TMP_DIR}/probe.err"
PROBE_PID=""

log() { printf '\033[36m[rolling-check]\033[0m %s\n' "$*"; }
fail() { printf '\033[31m[rolling-check] %s\033[0m\n' "$*" >&2; }

# 仅清理容器/网络/探针（首次预清残留时不能删 $TMP_DIR，后面还要往里写探针摘要）
cleanup_containers() {
  if [ -n "$PROBE_PID" ]; then
    kill "$PROBE_PID" >/dev/null 2>&1 || true
  fi
  docker rm -f \
    "$BLUE_NAME" "$GREEN_NAME" "$WEB_NAME" "$PG_NAME" "$REDIS_NAME" \
    >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

cleanup() {
  cleanup_containers
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

# --- 预检 ---------------------------------------------------------------
command -v docker >/dev/null 2>&1 || {
  fail "未找到 docker，本脚本需要 Docker"
  exit 1
}
docker info >/dev/null 2>&1 || {
  fail "Docker daemon 未运行"
  exit 1
}
command -v curl >/dev/null 2>&1 || {
  fail "未找到 curl"
  exit 1
}
command -v node >/dev/null 2>&1 || {
  fail "未找到 node（用于运行压测探针 scripts/lib/rolling-probe.mjs）"
  exit 1
}

skip_build=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-build) skip_build=1 ;;
    -h | --help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      fail "未知参数: $1"
      exit 2
      ;;
  esac
  shift
done

cleanup_containers

# --- 1. 镜像 -------------------------------------------------------------
if [ "$skip_build" -eq 1 ]; then
  for tag in "$API_TAG" "$WEB_TAG" "$MIGRATE_TAG" "$SEED_TAG"; do
    docker image inspect "$tag" >/dev/null 2>&1 || {
      fail "本地没有镜像 $tag；去掉 --no-build 或先执行 bash scripts/docker-smoke.sh"
      exit 1
    }
  done
  log "复用本地镜像 $API_TAG / $WEB_TAG / $MIGRATE_TAG / $SEED_TAG"
else
  log "构建 API 镜像 $API_TAG（首次约 3-5 分钟）"
  docker build -f docker/Dockerfile.api -t "$API_TAG" .
  log "构建 web 镜像 $WEB_TAG"
  docker build -f docker/Dockerfile.web -t "$WEB_TAG" .
  log "构建 migrate 镜像 $MIGRATE_TAG"
  docker build -f docker/Dockerfile.api --target migrate -t "$MIGRATE_TAG" .
  log "构建 seed 镜像 $SEED_TAG"
  docker build -f docker/Dockerfile.api --target seed -t "$SEED_TAG" .
fi

# --- 2. 启动依赖服务 -----------------------------------------------------
log "启动 postgres / redis（digest 已固定）"
docker network create "$NETWORK" >/dev/null
docker run -d --name "$PG_NAME" --network "$NETWORK" \
  -e POSTGRES_USER=user -e POSTGRES_PASSWORD="$DB_PASSWORD" -e POSTGRES_DB=uniplate \
  "$PG_IMAGE" >/dev/null
docker run -d --name "$REDIS_NAME" --network "$NETWORK" "$REDIS_IMAGE" >/dev/null

wait_until() {
  local name="$1" check="$2" timeout="$3"
  local deadline=$(( $(date +%s) + timeout ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if eval "$check" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  fail "$name 在 ${timeout}s 内未就绪，日志："
  docker logs "$name" 2>&1 | tail -20 >&2 || true
  return 1
}

log "等待 postgres 就绪"
wait_until "$PG_NAME" "docker exec '$PG_NAME' pg_isready -U user -d uniplate" 30
log "等待 redis 就绪"
wait_until "$REDIS_NAME" "docker exec '$REDIS_NAME' redis-cli ping" 30

# --- 3. 迁移与 seed ------------------------------------------------------
log "执行 migrate.mjs（migrate 镜像）"
docker run --rm --network "$NETWORK" --read-only --tmpfs /tmp \
  -e DATABASE_URL="$DATABASE_URL" \
  "$MIGRATE_TAG" \
  node packages/database/scripts/migrate.mjs

log "执行 seed.js（seed 镜像）"
docker run --rm --network "$NETWORK" --read-only --tmpfs /tmp \
  -e DATABASE_URL="$DATABASE_URL" \
  -e REDIS_URL="$REDIS_URL" \
  -e SEED_ALLOW_DESTRUCTIVE=true \
  -e SEED_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  "$SEED_TAG" \
  node packages/database/dist/seed.js
log "✔ seed 通过"

# --- 4. 启动两个 API 槽位与 nginx ---------------------------------------
# 第 4 个参数：spool 目录。验证只关心转发与优雅关闭，显式关闭本地 spool
# （容器内无需可写数据目录）。
start_api() {
  local name="$1" alias="$2" port="$3"
  log "启动 API 槽位 $alias（127.0.0.1:${port} → 8080）"
  docker run -d --name "$name" --network "$NETWORK" \
    --network-alias "$alias" \
    -p "127.0.0.1:${port}:8080" \
    -e NODE_ENV=production \
    -e DATABASE_URL="$DATABASE_URL" \
    -e REDIS_URL="$REDIS_URL" \
    -e JWT_SECRET="$JWT_SECRET" \
    -e CORS_ORIGIN="$CORS_ORIGIN" \
    -e OPERATION_LOG_SPOOL_DIR=off \
    "$API_TAG" >/dev/null
}

wait_ready() {
  local url="$1" container="$2" timeout="$3"
  local deadline=$(( $(date +%s) + timeout ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null || true)" != "true" ]; then
      fail "$container 已退出，日志："
      docker logs "$container" 2>&1 | tail -30 >&2 || true
      return 1
    fi
    if curl -fsS "$url" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  return 1
}

start_api "$BLUE_NAME" api-blue "$BLUE_PORT"
start_api "$GREEN_NAME" api-green "$GREEN_PORT"

log "等待 api-blue / api-green /health/ready"
wait_ready "http://127.0.0.1:${BLUE_PORT}/health/ready" "$BLUE_NAME" "$HEALTH_TIMEOUT" || {
  fail "api-blue 未在 ${HEALTH_TIMEOUT}s 内就绪"
  exit 1
}
wait_ready "http://127.0.0.1:${GREEN_PORT}/health/ready" "$GREEN_NAME" "$HEALTH_TIMEOUT" || {
  fail "api-green 未在 ${HEALTH_TIMEOUT}s 内就绪"
  exit 1
}
log "✔ 两个 API 槽位已就绪"

log "启动 web（nginx，127.0.0.1:${WEB_PORT} → 8080）"
docker run -d --name "$WEB_NAME" --network "$NETWORK" \
  -p "127.0.0.1:${WEB_PORT}:8080" \
  "$WEB_TAG" >/dev/null

web_deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
web_ready=0
while [ "$(date +%s)" -lt "$web_deadline" ]; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$WEB_NAME" 2>/dev/null || true)" != "true" ]; then
    fail "web 容器已退出，日志："
    docker logs "$WEB_NAME" 2>&1 | tail -40 >&2 || true
    exit 1
  fi
  body="$(curl -fsS "http://127.0.0.1:${WEB_PORT}/" 2>/dev/null || true)"
  if printf '%s' "$body" | grep -q '<div id="root"></div>'; then
    web_ready=1
    break
  fi
  sleep 0.5
done
[ "$web_ready" -eq 1 ] || {
  fail "web 首页在 ${HEALTH_TIMEOUT}s 内不可达，日志："
  docker logs "$WEB_NAME" 2>&1 | tail -40 >&2 || true
  exit 1
}
log "✔ nginx 首页可达，开始滚动重启"

# --- 5. 持续压测 + 逐个槽位重启 ------------------------------------------
log "启动压测探针（每 ${PROBE_INTERVAL_MS}ms 请求 http://127.0.0.1:${WEB_PORT}/api/health/live）"
node scripts/lib/rolling-probe.mjs \
  --url "http://127.0.0.1:${WEB_PORT}/api/health/live" \
  --interval-ms "$PROBE_INTERVAL_MS" \
  --max-duration-ms 180000 \
  --stop-file "$PROBE_STOP" \
  --output "$PROBE_OUT" \
  >/dev/null 2>"$PROBE_ERR" &
PROBE_PID=$!

# 让探针先产生一批基线请求，再开始滚动重启
sleep 1

# 一次槽位重启：先优雅停止（SIGTERM → 等待在途请求与日志 drain），再启动并等 ready。
# 期间 nginx 的被动健康检查把该槽位摘除，所有请求重试到另一健康槽位。
restart_slot() {
  local name="$1" alias="$2" port="$3"
  log "优雅停止 ${alias}（${name}，SIGTERM，最多等待 65s）"
  docker stop -t 65 "$name" >/dev/null
  log "重新启动 ${alias}"
  docker start "$name" >/dev/null
  wait_ready "http://127.0.0.1:${port}/health/ready" "$name" "$HEALTH_TIMEOUT" || {
    fail "${alias} 重启后未在 ${HEALTH_TIMEOUT}s 内就绪，日志："
    docker logs "$name" 2>&1 | tail -40 >&2 || true
    exit 1
  }
  log "✔ ${alias} 已恢复就绪（另一实例全程承接流量）"
}

restart_slot "$BLUE_NAME" api-blue "$BLUE_PORT"
# 等待 nginx 的 fail_timeout（5s）结束、api-blue 重新被纳入轮询后再停 green：
# 否则停 green 时 nginx 仍把刚恢复的 blue 标记为 failed，短暂无可用上游（502）。
log "等待 ${SETTLE_SECONDS}s 让 nginx 结束 api-blue 的被动摘除期"
sleep "$SETTLE_SECONDS"
restart_slot "$GREEN_NAME" api-green "$GREEN_PORT"

# --- 6. 收尾并断言 -------------------------------------------------------
touch "$PROBE_STOP"
wait "$PROBE_PID" || true
PROBE_PID=""

if [ ! -s "$PROBE_OUT" ]; then
  fail "压测探针未产出摘要，stderr："
  cat "$PROBE_ERR" >&2 || true
  exit 1
fi

read -r TOTAL OK THROTTLED CLIENT_ERRORS SERVER_ERRORS NETWORK_ERRORS DURATION < <(
  node -e '
    const fs = require("node:fs");
    const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    console.log([
      s.total ?? 0,
      s.ok ?? 0,
      s.throttled ?? 0,
      s.clientErrors ?? 0,
      s.serverErrors ?? 0,
      s.networkErrors ?? 0,
      s.durationMs ?? 0,
    ].join(" "));
  ' "$PROBE_OUT"
)

log "压测统计：总请求 ${TOTAL}，2xx ${OK}，429 限流 ${THROTTLED}，其它 4xx ${CLIENT_ERRORS}，5xx ${SERVER_ERRORS}，网络错误 ${NETWORK_ERRORS}，耗时 ${DURATION}ms"

if [ "$SERVER_ERRORS" -ne 0 ] || [ "$NETWORK_ERRORS" -ne 0 ] || [ "$OK" -lt 1 ]; then
  fail "滚动重启期间出现异常：5xx=${SERVER_ERRORS} 网络错误=${NETWORK_ERRORS} 2xx=${OK}"
  cat "$PROBE_OUT" >&2
  exit 1
fi

log "✔ 滚动重启期间无 5xx（两个槽位依次完成优雅停止 → 就绪恢复）"
