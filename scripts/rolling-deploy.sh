#!/usr/bin/env bash
#
# API 双实例滚动发布（#358）
#
# 生产 compose 定义了两个常驻 API 槽位（api-blue / api-green），web 容器的
# nginx upstream 对两者做被动健康检查并轮询转发。本脚本按槽位逐个重建：
#   1. 构建新镜像（--no-build 可跳过，改为复用已拉取/已构建的镜像）；
#   2. 执行一次数据库迁移（--no-migrate 可跳过）；
#   3. 蓝 → 绿依次 `up -d --no-deps --force-recreate`，每个槽位必须等
#      /health/ready 返回 200 才继续下一个槽位。
# 任一槽位重建失败时脚本立即退出（另一槽位仍在服务），修复后重跑即可收敛。
#
# 用法：
#   bash scripts/rolling-deploy.sh [--no-build] [--no-migrate] [--env-file <path>]
#
# 环境变量：
#   COMPOSE_ENV_FILE   默认 .env.prod；也可用 --env-file 覆盖
#   COMPOSE_FILE       默认 docker-compose.prod.yml
#   IMAGE_TAG          可选：API 镜像 tag（compose 使用 uniplate-admin-api:${IMAGE_TAG:-latest}）；
#                      发布推荐显式指定（如 git 短 SHA），回滚时切回旧 tag 重跑
#                      --no-build --no-migrate
#   ROLLOUT_HEALTH_TIMEOUT  每个槽位等待 /health/ready 的秒数（默认 60）
#   ROLLOUT_SETTLE_SECONDS  每个槽位就绪后等待 nginx 结束被动摘除期的秒数（默认 6，
#                          必须大于 nginx.conf 的 fail_timeout=5s，避免下一槽位被
#                          重建时出现两个槽位同时不可用）
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ENV_FILE="${COMPOSE_ENV_FILE:-.env.prod}"
HEALTH_TIMEOUT="${ROLLOUT_HEALTH_TIMEOUT:-60}"
SETTLE_SECONDS="${ROLLOUT_SETTLE_SECONDS:-6}"
BUILD=1
MIGRATE=1

log() { printf '\033[36m[rolling]\033[0m %s\n' "$*"; }
fail() { printf '\033[31m[rolling] %s\033[0m\n' "$*" >&2; }

usage() {
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --no-build) BUILD=0 ;;
    --no-migrate) MIGRATE=0 ;;
    --env-file)
      shift
      [ "$#" -gt 0 ] || { fail "--env-file 缺少路径参数"; exit 2; }
      ENV_FILE="$1"
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      fail "未知参数: $1"
      usage >&2
      exit 2
      ;;
  esac
  shift
done

command -v docker >/dev/null 2>&1 || {
  fail "未找到 docker"
  exit 1
}
docker info >/dev/null 2>&1 || {
  fail "Docker daemon 未运行"
  exit 1
}
command -v curl >/dev/null 2>&1 || {
  fail "未找到 curl（用于等待 /health/ready）"
  exit 1
}
[ -f "$ENV_FILE" ] || {
  fail "环境变量文件不存在: $ENV_FILE（用 --env-file 指定）"
  exit 1
}
[ -f "$COMPOSE_FILE" ] || {
  fail "compose 文件不存在: $COMPOSE_FILE"
  exit 1
}

# shellcheck disable=SC2206 # compose 参数需要按空格拆分
COMPOSE=(docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE")

log "compose 文件: $COMPOSE_FILE · env 文件: $ENV_FILE"

if [ "$BUILD" -eq 1 ]; then
  log "构建 API 镜像（两个槽位共享同一镜像）"
  "${COMPOSE[@]}" build api-blue api-green
else
  log "跳过镜像构建（--no-build）"
fi

# 重建槽位走 --no-deps，不会自动拉起被依赖的服务：先确保 postgres/redis 运行
# 并等待 healthcheck 通过（首次部署或基础服务被停掉后重跑滚动脚本也不会连不上 Redis）。
log "确保基础依赖 postgres / redis 运行并就绪"
"${COMPOSE[@]}" up -d --wait postgres redis

if [ "$MIGRATE" -eq 1 ]; then
  log "执行数据库迁移（migrate 一次性容器）"
  "${COMPOSE[@]}" run --rm migrate
else
  log "跳过数据库迁移（--no-migrate）"
fi

# 解析槽位的宿主回环端口：docker compose port <service> 8080 → 127.0.0.1:8080
slot_port() {
  local service="$1"
  local mapping
  mapping="$("${COMPOSE[@]}" port "$service" 8080 | tail -n 1 || true)"
  printf '%s' "${mapping##*:}"
}

# 等待槽位就绪：容器提前退出时立即失败并打印日志，避免干等超时
wait_ready() {
  local service="$1"
  local port="$2"
  local container deadline
  container="$("${COMPOSE[@]}" ps -q "$service" | head -n 1 || true)"
  [ -n "$container" ] || {
    fail "找不到 $service 的容器"
    return 1
  }
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null || true)" != "true" ]; then
      fail "$service 容器已退出，最近日志："
      "${COMPOSE[@]}" logs --tail 40 "$service" >&2 || true
      return 1
    fi
    if curl -fsS "http://127.0.0.1:${port}/health/ready" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  fail "$service 在 ${HEALTH_TIMEOUT}s 内未通过 /health/ready，最近日志："
  "${COMPOSE[@]}" logs --tail 40 "$service" >&2 || true
  return 1
}

for slot in blue green; do
  service="api-$slot"
  log "重建 $service（--no-deps --force-recreate），另一槽位继续服务"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate "$service"

  port="$(slot_port "$service")"
  [ -n "$port" ] || {
    fail "无法解析 $service 的宿主端口（检查 API_BLUE_PORT / API_GREEN_PORT）"
    exit 1
  }

  log "等待 $service 就绪（http://127.0.0.1:${port}/health/ready，上限 ${HEALTH_TIMEOUT}s）"
  wait_ready "$service" "$port" || {
    fail "$service 滚动失败：另一槽位仍在服务；修复后重跑本脚本即可收敛"
    exit 1
  }
  log "✔ $service 已就绪"

  # nginx 把连接失败的槽位摘除 fail_timeout（5s）；若不等它结束就重建下一个
  # 槽位，会出现两个槽位同时被视为不可用的窗口（502）。等摘除期结束后再继续。
  if [ "$slot" = "blue" ]; then
    log "等待 ${SETTLE_SECONDS}s 让 nginx 结束 $service 的被动摘除期，再重建下一槽位"
    sleep "$SETTLE_SECONDS"
  fi
done

log "✔ 滚动发布完成：api-blue 与 api-green 均已更新并通过就绪检查"
