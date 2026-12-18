#!/usr/bin/env bash
# cron / systemd 入口：加载生产环境变量、补全 PATH、加进程锁，再执行备份。
#
# 直接给 crontab 写 `pnpm db:backup` 通常会失败：cron 的 PATH 里没有 docker，
# 也不会读取 .env.prod。本脚本把这两件事固定下来，并保证两次调度重叠时
# 只有一个进程真正备份。
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/backup.sh
source "$SCRIPT_DIR/lib/backup.sh"

BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-/etc/uniplate/backup.env}"
if [[ -f "$BACKUP_ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  source "$BACKUP_ENV_FILE"
  set +a
elif [[ "${BACKUP_ENV_FILE_OPTIONAL:-false}" != "true" ]]; then
  # 默认为生产 cron：缺配置时必须失败，否则会静默备份到本地默认目录，
  # 既不加密也不上传，看上去却「每天都有备份」。
  echo "备份配置不存在: $BACKUP_ENV_FILE（本地调试可显式设置 BACKUP_ENV_FILE_OPTIONAL=true）" >&2
  exit 1
fi

# cron 默认 PATH 很短，docker/rclone/age 通常不在里面。
export PATH="${BACKUP_PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"

if ! backup_acquire_lock; then
  # 重叠调度不是故障，不能触发告警。
  exit 0
fi
trap backup_release_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

status=0
bash "$SCRIPT_DIR/db-backup.sh" "$@" || status=$?
exit "$status"
