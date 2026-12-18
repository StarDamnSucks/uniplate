#!/usr/bin/env bash
# 检查最近一次成功备份是否足够新。
#
# 用途：cron/systemd 之外的独立监控（如 node_exporter textfile 之外的黑盒探测）、
# 上线检查或人工巡检。退出码 0 表示新鲜，1 表示缺失/过期。
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/backup.sh
source "$SCRIPT_DIR/lib/backup.sh"

# 每日备份 + 1 次重试的余量；超过该时长说明自动调度或备份本身已经坏了。
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-30}"

if ! [[ "$BACKUP_MAX_AGE_HOURS" =~ ^[0-9]+$ ]] || [[ "$BACKUP_MAX_AGE_HOURS" -le 0 ]]; then
  echo "BACKUP_MAX_AGE_HOURS 必须是正整数: $BACKUP_MAX_AGE_HOURS" >&2
  exit 2
fi

state_file="$(backup_state_file)"
epoch="$(backup_last_success_epoch || true)"
if [[ -z "$epoch" ]]; then
  echo "备份状态异常：未找到有效的最近成功时间（$state_file）" >&2
  exit 1
fi

now="$(backup_now_epoch)"
age_seconds=$(( now - epoch ))
max_seconds=$(( BACKUP_MAX_AGE_HOURS * 3600 ))

if [[ "$age_seconds" -gt "$max_seconds" ]]; then
  echo "备份状态异常：最近成功备份在 ${age_seconds}s 前，超过阈值 ${BACKUP_MAX_AGE_HOURS}h（$state_file）" >&2
  exit 1
fi

echo "备份状态正常：最近成功备份在 ${age_seconds}s 前（阈值 ${BACKUP_MAX_AGE_HOURS}h）"
echo "状态文件: $state_file"
