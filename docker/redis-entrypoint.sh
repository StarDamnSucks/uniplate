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

conf="/tmp/redis.conf"
umask 077
cat > "$conf" <<EOF
appendonly yes
requirepass ${REDIS_PASSWORD}
EOF

# 官方镜像的 docker-entrypoint.sh 只在 $1=redis-server 时才降权到 redis 用户；
# 这里显式用 su-exec 降权，保持与本仓库其它容器一致的最小权限姿态。
if command -v su-exec >/dev/null 2>&1; then
  chown -R redis:redis /data 2>/dev/null || true
  chown redis:redis "$conf" 2>/dev/null || true
  exec su-exec redis redis-server "$conf"
fi

exec redis-server "$conf"
