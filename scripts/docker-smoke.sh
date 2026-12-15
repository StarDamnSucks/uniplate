#!/usr/bin/env bash
#
# 本地镜像启动冒烟：证明「生产镜像能起来、/health 真的可达」。
#
# 背景：这件事原本由 CI 的 docker-build 作业负责，但它用
# `NODE_ENV=production` + `CORS_ORIGIN=http://localhost:8080` 起容器，而
# `apps/admin-api/src/config/env.ts` 会拒绝生产环境里的回环 Origin，于是这个
# 作业从 77ff397（2026-11-12）起一直失败，直到 Actions 被整体移除。
#
# 也就是说：这里默认给一个**合法**域名，让检查真正验证启动链路，而不是验证
# 环境变量校验器。想验证「校验会拦住回环」时，显式覆盖：
#
#   SMOKE_CORS_ORIGIN=http://localhost:8080 bash scripts/docker-smoke.sh --no-build
#
# 耗时：首次约 3-5 分钟（docker build 占大头），之后加 --no-build 约 20-40 秒。
# 只用于改 Dockerfile / 环境变量 / 发布前，不进默认门禁。
#
# 用法：
#   bash scripts/docker-smoke.sh             # 构建 + 起容器 + 校验 /health
#   bash scripts/docker-smoke.sh --no-build  # 复用本地镜像，只跑启动与校验
#
# 环境变量：
#   SMOKE_IMAGE          镜像 tag（默认 uniplate-admin-api:smoke）
#   SMOKE_PORT           宿主机端口（默认 18080，只绑 127.0.0.1）
#   SMOKE_CORS_ORIGIN    生产模式下必须是非回环的 scheme+host
#   SMOKE_JWT_SECRET     至少 32 位
#   SMOKE_HEALTH_TIMEOUT /health 等待上限（秒，默认 40）
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="${SMOKE_IMAGE:-uniplate-admin-api:smoke}"
PORT="${SMOKE_PORT:-18080}"
CORS_ORIGIN="${SMOKE_CORS_ORIGIN:-https://admin.example.com}"
JWT_SECRET="${SMOKE_JWT_SECRET:-0123456789abcdef0123456789abcdef}"
DB_PASSWORD="${SMOKE_DB_PASSWORD:-smoke-db-pass-9f2c7e}"
HEALTH_TIMEOUT="${SMOKE_HEALTH_TIMEOUT:-40}"

NETWORK="uniplate-smoke-net"
PG_NAME="uniplate-smoke-pg"
REDIS_NAME="uniplate-smoke-redis"
API_NAME="uniplate-smoke-api"

# 依赖服务镜像：与 docker-compose.yml 保持同一 tag，固定 digest 防 tag 被上游重指向
PG_IMAGE="postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6"
REDIS_IMAGE="redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"

DATABASE_URL="postgresql://user:${DB_PASSWORD}@${PG_NAME}:5432/uniplate"
REDIS_URL="redis://${REDIS_NAME}:6379"

log() { printf '\033[36m[smoke]\033[0m %s\n' "$*"; }
fail() { printf '\033[31m[smoke] %s\033[0m\n' "$*" >&2; }

# 无论成功失败都把容器与网络清掉，避免占用端口和磁盘
cleanup() {
  docker rm -f "$API_NAME" "$PG_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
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
  fail "未找到 curl，无法探测 /health"
  exit 1
}

skip_build=0
[ "${1:-}" = "--no-build" ] && skip_build=1

# 上上次被 Ctrl-C 打断时可能留下同名资源
cleanup

# --- 1. 构建镜像 ---------------------------------------------------------
if [ "$skip_build" -eq 1 ]; then
  docker image inspect "$IMAGE" >/dev/null 2>&1 || {
    fail "本地没有镜像 $IMAGE，去掉 --no-build 先构建一次"
    exit 1
  }
  log "复用本地镜像 $IMAGE"
else
  log "构建镜像 $IMAGE（首次约 3-5 分钟）"
  docker build -f docker/Dockerfile.api -t "$IMAGE" .
fi

# --- 2. 起依赖服务 -------------------------------------------------------
log "启动 postgres:16-alpine / redis:7-alpine（digest 已固定）"
docker network create "$NETWORK" >/dev/null
docker run -d --name "$PG_NAME" --network "$NETWORK" \
  -e POSTGRES_USER=user -e POSTGRES_PASSWORD="$DB_PASSWORD" -e POSTGRES_DB=uniplate \
  "$PG_IMAGE" >/dev/null
docker run -d --name "$REDIS_NAME" --network "$NETWORK" "$REDIS_IMAGE" >/dev/null

log "等待 postgres 就绪"
pg_ready=0
for _ in $(seq 1 60); do
  if docker exec "$PG_NAME" pg_isready -U user -d uniplate >/dev/null 2>&1; then
    pg_ready=1
    break
  fi
  sleep 0.5
done
if [ "$pg_ready" -ne 1 ]; then
  fail "postgres 30 秒内未就绪，日志："
  docker logs "$PG_NAME" 2>&1 | tail -20
  exit 1
fi

# --- 3. 迁移 -------------------------------------------------------------
# 迁移跑在**镜像自身**里，这样顺带验证镜像内的 Prisma CLI 与 schema 路径可用
log "执行 prisma migrate deploy（在镜像内）"
docker run --rm --network "$NETWORK" \
  -e DATABASE_URL="$DATABASE_URL" \
  "$IMAGE" \
  packages/database/node_modules/.bin/prisma migrate deploy \
  --schema packages/database/prisma/schema.prisma

# --- 4. 起 API -----------------------------------------------------------
log "启动 API 容器（NODE_ENV=production, CORS_ORIGIN=$CORS_ORIGIN）"
docker run -d --name "$API_NAME" --network "$NETWORK" \
  -p "127.0.0.1:${PORT}:8080" \
  -e NODE_ENV=production \
  -e DATABASE_URL="$DATABASE_URL" \
  -e REDIS_URL="$REDIS_URL" \
  -e JWT_SECRET="$JWT_SECRET" \
  -e CORS_ORIGIN="$CORS_ORIGIN" \
  "$IMAGE" >/dev/null

# --- 5. 等 /health -------------------------------------------------------
# 容器提前退出时立刻报错并打日志：环境变量非法这类问题 2 秒就能定位，
# 不该让调用方干等满 40 秒超时。
log "等待 http://127.0.0.1:${PORT}/health（上限 ${HEALTH_TIMEOUT}s）"
deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$API_NAME" 2>/dev/null)" != "true" ]; then
    fail "API 容器已退出，日志："
    docker logs "$API_NAME" 2>&1 | tail -40
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    log "✔ /health 通过"
    curl -fsS "http://127.0.0.1:${PORT}/health"
    printf '\n'
    exit 0
  fi
  sleep 1
done

fail "/health 在 ${HEALTH_TIMEOUT}s 内未通过，日志："
docker logs "$API_NAME" 2>&1 | tail -40
exit 1
