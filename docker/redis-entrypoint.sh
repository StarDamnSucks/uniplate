#!/bin/sh
# Redis 启动脚本：把密码写进 600 的临时配置再启动，
# 避免 `--requirepass <password>` 出现在 docker inspect / ps 的命令行里。
set -eu

if [ -z "${REDIS_PASSWORD:-}" ]; then
  echo "REDIS_PASSWORD 未设置，拒绝启动" >&2
  exit 1
fi

# 密码会被原样写入配置文件：拒绝空白字符，避免换行注入额外配置项
case "$REDIS_PASSWORD" in
  *[[:space:]]*)
    echo "REDIS_PASSWORD 不能包含空白字符" >&2
    exit 1
    ;;
esac

# ── 内存上限 ──────────────────────────────────────────────────────────────
# 容器还有一层 cgroup 上限（docker-compose.prod.yml 的 mem_limit），Redis 必须
# 在更低的位置先停下：否则内核会在 cgroup 上限处 OOM-kill 进程，缓存、限流、
# 分布式锁和 Token 黑名单会同时丢失。默认 256mb 约为 512m 容器的一半，
# 给 AOF rewrite 的 fork/COW、客户端输出缓冲和 Redis 自身开销留出余量。
maxmemory="${REDIS_MAXMEMORY:-256mb}"
# 默认不淘汰：同一实例同时承载缓存、限流、锁与黑名单，任何淘汰策略都可能
# 静默丢掉锁或黑名单键。内存满时宁可写入失败（应用已有降级路径），也不丢数据。
maxmemory_policy="${REDIS_MAXMEMORY_POLICY:-noeviction}"

# 两个值都会被原样写入配置文件：拒绝空白（换行注入）并做基本格式校验
case "$maxmemory" in
  "" | *[[:space:]]*)
    echo "REDIS_MAXMEMORY 不能为空或包含空白字符" >&2
    exit 1
    ;;
esac
case "$maxmemory_policy" in
  noeviction | allkeys-lru | allkeys-lfu | allkeys-random | \
    volatile-lru | volatile-lfu | volatile-random | volatile-ttl) ;;
  *)
    echo "REDIS_MAXMEMORY_POLICY 非法: $maxmemory_policy" >&2
    exit 1
    ;;
esac
# 非 noeviction 时锁/黑名单键同样带 TTL，可能被淘汰：启动时明确告警
if [ "$maxmemory_policy" != "noeviction" ]; then
  echo "警告：$maxmemory_policy 可能淘汰分布式锁或 Token 黑名单键，请确认业务可接受" >&2
fi

conf="/tmp/redis.conf"
umask 077
cat > "$conf" <<EOF
appendonly yes
requirepass ${REDIS_PASSWORD}
maxmemory ${maxmemory}
maxmemory-policy ${maxmemory_policy}
EOF

# 官方镜像的 docker-entrypoint.sh 只在 $1=redis-server 时才降权到 redis 用户；
# 这里显式用 su-exec 降权，保持与本仓库其它容器一致的最小权限姿态。
if command -v su-exec >/dev/null 2>&1; then
  chown -R redis:redis /data 2>/dev/null || true
  chown redis:redis "$conf" 2>/dev/null || true
  exec su-exec redis redis-server "$conf"
fi

exec redis-server "$conf"
