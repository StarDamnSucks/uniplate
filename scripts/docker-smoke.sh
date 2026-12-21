#!/usr/bin/env bash
#
# 本地镜像启动冒烟：证明「生产镜像能起来、API /health/ready 与 web 首页真的可达」。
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
#   bash scripts/docker-smoke.sh             # 构建 API/web/migrate/seed + 迁移/seed + 校验
#   bash scripts/docker-smoke.sh --no-build  # 复用本地镜像，只跑迁移/启动/校验
#
# 环境变量：
#   SMOKE_IMAGE          API 镜像 tag（默认 uniplate-admin-api:smoke）
#   SMOKE_MIGRATE_IMAGE  migrate 镜像 tag（默认 uniplate-admin-api-migrate:smoke）
#   SMOKE_SEED_IMAGE     seed 镜像 tag（默认 uniplate-admin-api-seed:smoke）
#   SMOKE_WEB_IMAGE      web 镜像 tag（默认 uniplate-admin-web:smoke）
#   SMOKE_PORT           API 宿主机端口（默认 18080，只绑 127.0.0.1）
#   SMOKE_WEB_PORT       web 宿主机端口（默认 18081，只绑 127.0.0.1）
#   SMOKE_CORS_ORIGIN    生产模式下必须是非回环的 scheme+host
#   SMOKE_JWT_SECRET     至少 32 位
#   SMOKE_ADMIN_PASSWORD 冒烟 seed 写入的 admin 口令（默认满足强度策略）
#   SMOKE_HEALTH_TIMEOUT /health/ready 等待上限（秒，默认 40）
#   SMOKE_API_MAX_MB     API 镜像体积上限（MB，默认 400，须严格小于）
#   SMOKE_SEED_MAX_MB    seed 镜像体积上限（MB，默认 400，须严格小于）
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE="${SMOKE_IMAGE:-uniplate-admin-api:smoke}"
MIGRATE_TAG="${SMOKE_MIGRATE_IMAGE:-uniplate-admin-api-migrate:smoke}"
SEED_TAG="${SMOKE_SEED_IMAGE:-uniplate-admin-api-seed:smoke}"
PORT="${SMOKE_PORT:-18080}"
WEB_TAG="${SMOKE_WEB_IMAGE:-uniplate-admin-web:smoke}"
WEB_PORT="${SMOKE_WEB_PORT:-18081}"
CORS_ORIGIN="${SMOKE_CORS_ORIGIN:-https://admin.example.com}"
JWT_SECRET="${SMOKE_JWT_SECRET:-0123456789abcdef0123456789abcdef}"
DB_PASSWORD="${SMOKE_DB_PASSWORD:-smoke-db-pass-9f2c7e}"
ADMIN_PASSWORD="${SMOKE_ADMIN_PASSWORD:-Smoke-Admin-9f2c7e}"
HEALTH_TIMEOUT="${SMOKE_HEALTH_TIMEOUT:-40}"
API_MAX_MB="${SMOKE_API_MAX_MB:-400}"
SEED_MAX_MB="${SMOKE_SEED_MAX_MB:-400}"

NETWORK="uniplate-smoke-net"
PG_NAME="uniplate-smoke-pg"
REDIS_NAME="uniplate-smoke-redis"
API_NAME="uniplate-smoke-api"
WEB_NAME="uniplate-smoke-web"

# 依赖服务镜像：与 docker-compose.yml 保持同一 tag，固定 digest 防 tag 被上游重指向
PG_IMAGE="postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6"
REDIS_IMAGE="redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"

DATABASE_URL="postgresql://user:${DB_PASSWORD}@${PG_NAME}:5432/uniplate"
REDIS_URL="redis://${REDIS_NAME}:6379"

log() { printf '\033[36m[smoke]\033[0m %s\n' "$*"; }
fail() { printf '\033[31m[smoke] %s\033[0m\n' "$*" >&2; }

# 无论成功失败都把容器与网络清掉，避免占用端口和磁盘
cleanup() {
  docker rm -f "$API_NAME" "$WEB_NAME" "$PG_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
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
  fail "未找到 curl，无法探测 /health/ready"
  exit 1
}

skip_build=0
[ "${1:-}" = "--no-build" ] && skip_build=1

# 上上次被 Ctrl-C 打断时可能留下同名资源
cleanup

# --- 1. 构建镜像（API + web + migrate + seed）----------------------------
if [ "$skip_build" -eq 1 ]; then
  for tag in "$IMAGE" "$WEB_TAG" "$MIGRATE_TAG" "$SEED_TAG"; do
    docker image inspect "$tag" >/dev/null 2>&1 || {
      fail "本地没有镜像 $tag，去掉 --no-build 先构建一次"
      exit 1
    }
  done
  log "复用本地镜像 $IMAGE / $WEB_TAG / $MIGRATE_TAG / $SEED_TAG"
else
  log "构建 API 镜像 $IMAGE（首次约 3-5 分钟）"
  docker build -f docker/Dockerfile.api -t "$IMAGE" .
  log "构建 web 镜像 $WEB_TAG"
  docker build -f docker/Dockerfile.web -t "$WEB_TAG" .
  # 与 API 共用 Dockerfile.api 的 builder 缓存，只多出各自很小的运行层
  log "构建 migrate 镜像 $MIGRATE_TAG"
  docker build -f docker/Dockerfile.api --target migrate -t "$MIGRATE_TAG" .
  log "构建 seed 镜像 $SEED_TAG"
  docker build -f docker/Dockerfile.api --target seed -t "$SEED_TAG" .
fi

# --- 1.5 镜像体积门禁（#298：API/seed 目标 < 400MB）-----------------------
image_size_mb() {
  echo $(( $(docker image inspect --format '{{.Size}}' "$1") / 1048576 ))
}
API_SIZE_MB="$(image_size_mb "$IMAGE")"
SEED_SIZE_MB="$(image_size_mb "$SEED_TAG")"
WEB_SIZE_MB="$(image_size_mb "$WEB_TAG")"
log "镜像体积：API ${API_SIZE_MB}MB · seed ${SEED_SIZE_MB}MB · web ${WEB_SIZE_MB}MB"
if [ "$API_SIZE_MB" -ge "$API_MAX_MB" ]; then
  fail "API 镜像 ${API_SIZE_MB}MB 超过上限（须 < ${API_MAX_MB}MB）"
  exit 1
fi
if [ "$SEED_SIZE_MB" -ge "$SEED_MAX_MB" ]; then
  fail "seed 镜像 ${SEED_SIZE_MB}MB 超过上限（须 < ${SEED_MAX_MB}MB）"
  exit 1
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

log "等待 redis 就绪"
redis_ready=0
for _ in $(seq 1 60); do
  if docker exec "$REDIS_NAME" redis-cli ping 2>/dev/null | grep -q PONG; then
    redis_ready=1
    break
  fi
  sleep 0.5
done
if [ "$redis_ready" -ne 1 ]; then
  fail "redis 30 秒内未就绪，日志："
  docker logs "$REDIS_NAME" 2>&1 | tail -20
  exit 1
fi

# --- 3. 迁移 -------------------------------------------------------------
# 迁移跑在独立的 migrate 镜像里（生产 compose 的 migrate 服务 target: migrate），
# 走与生产 compose 相同的统一入口：
# 先并发预建大表索引，再执行 prisma migrate deploy。
log "执行 migrate.mjs（在 migrate 镜像内）"
docker run --rm --network "$NETWORK" --read-only --tmpfs /tmp \
  -e DATABASE_URL="$DATABASE_URL" \
  "$MIGRATE_TAG" \
  node packages/database/scripts/migrate.mjs

# 真实查询一次，确认 API/seed 共用的最小 Prisma 运行目录没有漏掉引擎或入口文件
log "校验 API 镜像内 Prisma 查询引擎"
docker run --rm --network "$NETWORK" --read-only --tmpfs /tmp \
  -e DATABASE_URL="$DATABASE_URL" \
  "$IMAGE" \
  node -e 'const { PrismaClient } = require("@prisma/client"); const p = new PrismaClient(); p.$queryRawUnsafe("SELECT 1").then(() => p.$disconnect()).then(() => console.log("✔ Prisma 查询通过")).catch((e) => { console.error(e); process.exit(1); })'

# --- 3.5 seed -------------------------------------------------------------
log "执行 seed.js（在 seed 镜像内）"
docker run --rm --network "$NETWORK" --read-only --tmpfs /tmp \
  -e DATABASE_URL="$DATABASE_URL" \
  -e REDIS_URL="$REDIS_URL" \
  -e SEED_ALLOW_DESTRUCTIVE=true \
  -e SEED_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  "$SEED_TAG" \
  node packages/database/dist/seed.js
log "✔ seed 通过"

# --- 4. 起 API -----------------------------------------------------------
log "启动 API 容器（NODE_ENV=production, CORS_ORIGIN=$CORS_ORIGIN）"
docker run -d --name "$API_NAME" --network "$NETWORK" --network-alias api-blue --network-alias api-green \
  -p "127.0.0.1:${PORT}:8080" \
  -e NODE_ENV=production \
  -e DATABASE_URL="$DATABASE_URL" \
  -e REDIS_URL="$REDIS_URL" \
  -e JWT_SECRET="$JWT_SECRET" \
  -e CORS_ORIGIN="$CORS_ORIGIN" \
  "$IMAGE" >/dev/null

# --- 5. 等 /health/ready -------------------------------------------------------
# 容器提前退出时立刻报错并打日志：环境变量非法这类问题 2 秒就能定位，
# 不该让调用方干等满 40 秒超时。
log "等待 http://127.0.0.1:${PORT}/health/ready（上限 ${HEALTH_TIMEOUT}s）"
deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
api_ready=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$API_NAME" 2>/dev/null)" != "true" ]; then
    fail "API 容器已退出，日志："
    docker logs "$API_NAME" 2>&1 | tail -40
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${PORT}/health/ready" >/dev/null 2>&1; then
    log "✔ /health/ready 通过"
    api_ready=1
    break
  fi
  sleep 1
done

if [ "$api_ready" -ne 1 ]; then
  fail "/health/ready 在 ${HEALTH_TIMEOUT}s 内未通过，日志："
  docker logs "$API_NAME" 2>&1 | tail -40
  exit 1
fi
curl -fsS "http://127.0.0.1:${PORT}/health/ready"
printf '\n'

# --- 6. 起 web 并校验首页 ------------------------------------------------
# nginx 启动时就会解析 upstream 的 api-blue / api-green（双实例槽位），
# 所以 web 必须和同时带这两个网络别名的 API 容器在同一网络；同时确认镜像
# 真的能吐出入口页，覆盖 Dockerfile.web 未拷 schema 导致依赖层安装失败的回归。
log "启动 web 容器（127.0.0.1:${WEB_PORT}）"
docker run -d --name "$WEB_NAME" --network "$NETWORK" \
  -p "127.0.0.1:${WEB_PORT}:8080" \
  "$WEB_TAG" >/dev/null

log "等待 http://127.0.0.1:${WEB_PORT}/（上限 ${HEALTH_TIMEOUT}s）"
web_deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
web_ready=0
while [ "$(date +%s)" -lt "$web_deadline" ]; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$WEB_NAME" 2>/dev/null)" != "true" ]; then
    fail "web 容器已退出，日志："
    docker logs "$WEB_NAME" 2>&1 | tail -40
    exit 1
  fi
  web_body="$(curl -fsS "http://127.0.0.1:${WEB_PORT}/" 2>/dev/null || true)"
  if printf '%s' "$web_body" | grep -q '<div id="root"></div>'; then
    log "✔ web 首页通过"
    web_ready=1
    break
  fi
  sleep 1
done

if [ "$web_ready" -ne 1 ]; then
  fail "web 首页在 ${HEALTH_TIMEOUT}s 内未通过，日志："
  docker logs "$WEB_NAME" 2>&1 | tail -40
  exit 1
fi

log "✔ 冒烟通过：API /health/ready 与 web 首页均可达"
