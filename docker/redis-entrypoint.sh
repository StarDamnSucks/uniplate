#!/bin/sh
# Redis 启动脚本：把配置写进 600 的临时文件再启动，
# 避免密码通过 `--requirepass <password>` 出现在 docker inspect / ps 的命令行里。
#
# 数据等级（issue #222）：Redis 是可丢弃的加速器与临时协调状态，不是数据库。
# 这里显式关闭 AOF 与 RDB：重启后所有 key 都会被应用从 PostgreSQL 重建。
# 哪些数据可以丢、丢失后的业务/安全影响见 docs/database/operations-runbook.md
# 的「Redis 部署姿态」一节；不要为了「重启不掉登录」重新打开持久化。
set -eu

# ── 认证 ──────────────────────────────────────────────────────────────────
# 生产 compose 用 ${REDIS_PASSWORD:?} 强制要求；本地开发允许为空（无认证）。
redis_password="${REDIS_PASSWORD:-}"
# 应用使用的受限 ACL 用户密码。未设置时沿用 default 用户（仅本地开发）。
redis_app_password="${REDIS_APP_PASSWORD:-}"

# 密码会被原样写入配置文件：拒绝空白字符，避免换行注入额外配置项
if [ -n "$redis_password" ]; then
  case "$redis_password" in
    *[[:space:]]*)
      echo "REDIS_PASSWORD 不能包含空白字符" >&2
      exit 1
      ;;
  esac
fi

if [ -n "$redis_app_password" ]; then
  if [ -z "$redis_password" ]; then
    # 没有 default 密码时任何人都能绕过 ACL 以 default 用户登录
    echo "设置了 REDIS_APP_PASSWORD 时必须同时设置 REDIS_PASSWORD" >&2
    exit 1
  fi
  # ACL 配置行以空格分隔 token，密码会被原样嵌入：
  # 只允许 URL 安全字符（REDIS_URL 里同样不需要 percent-encode）。
  case "$redis_app_password" in
    *[!A-Za-z0-9._~-]*)
      echo "REDIS_APP_PASSWORD 只能包含 A-Z a-z 0-9 . _ ~ -（建议 openssl rand -hex 32）" >&2
      exit 1
      ;;
  esac
fi

# ── 内存上限 ──────────────────────────────────────────────────────────────
# 容器还有一层 cgroup 上限（docker-compose.prod.yml 的 mem_limit），Redis 必须
# 在更低的位置先停下：否则内核会在 cgroup 上限处 OOM-kill 进程，缓存、限流、
# 分布式锁和 Token 黑名单会同时丢失。默认 256mb 约为 512m 容器的一半，
# 给客户端输出缓冲、分配器碎片和 Redis 自身开销留出余量（持久化已关闭，
# 不再有 AOF rewrite 的 fork/COW）。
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
{
  echo "# 由 docker/redis-entrypoint.sh 生成，勿手改"
  # 可丢弃缓存：不做 AOF，也不做 RDB 快照（save "" 关闭全部保存点）
  echo "appendonly no"
  echo 'save ""'
  if [ -n "$redis_password" ]; then
    echo "requirepass $redis_password"
  fi
  echo "maxmemory $maxmemory"
  echo "maxmemory-policy $maxmemory_policy"
  if [ -n "$redis_app_password" ]; then
    # 应用 ACL 用户：
    # - key 前缀与 packages/contracts 的 REDIS_KEYS 顶层命名空间一一对应；
    #   新增顶层前缀时必须同步这里，否则应用会收到 NOPERM。
    # - 命令集：读写 + 连接握手 + EVAL（缓存/限流/锁都用 Lua），
    #   再显式开放 INFO 与 SLOWLOG LEN 供 /metrics；-@dangerous 最后执行，
    #   因此 FLUSHDB / KEYS / CONFIG / ACL / DEBUG 等仍然不可用。
    # - default 用户保留给运维与健康检查，应用不应持有它的密码。
    echo "user app on >$redis_app_password resetkeys resetchannels -@all +@read +@write +@connection +eval -@dangerous +info +slowlog|len ~auth:* ~csrf:* ~perm:* ~cache:* ~lock:* ~log:* ~metrics:* ~throttle:*"
  fi
} > "$conf"

# 官方镜像的 docker-entrypoint.sh 只在 $1=redis-server 时才降权到 redis 用户；
# 这里显式用 su-exec 降权，保持与本仓库其它容器一致的最小权限姿态。
if command -v su-exec >/dev/null 2>&1; then
  chown -R redis:redis /data 2>/dev/null || true
  chown redis:redis "$conf" 2>/dev/null || true
  exec su-exec redis redis-server "$conf"
fi

exec redis-server "$conf"
