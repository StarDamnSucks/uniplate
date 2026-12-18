#!/usr/bin/env bash
# 清理 WAL 归档：只保留「最早仍保留的基线备份」之后需要的段。
#
# PostgreSQL 不会自动清理 archive_command 写入的归档目录；不清理会一直增长，
# 但清理过早会让旧基线无法恢复。这里以最早保留的基线（manifest.env 里的
# start_wal_file）为界，用 pg_archivecleanup 删除更早的段与 .backup 文件。
#
# 先确认 WAL 已同步到异地！本地归档删除后，只能依赖异地副本恢复。
#
# 用法：
#   DRY_RUN=1 pnpm db:wal:prune            # 只列出将删除的文件
#   CONFIRM_WAL_PRUNE=yes pnpm db:wal:prune  # 真正删除
#
# 环境变量：
#   COMPOSE_PROJECT_NAME    compose 项目名，默认 uniplate
#   PITR_BASE_BACKUP_DIR    基线目录，默认 backups/pitr/base
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
PITR_BASE_BACKUP_DIR="${PITR_BASE_BACKUP_DIR:-backups/pitr/base}"
DRY_RUN="${DRY_RUN:-0}"
CONFIRM_WAL_PRUNE="${CONFIRM_WAL_PRUNE:-}"
# 容器内路径，必须与 docker-compose.prod.yml 的挂载点一致
WAL_ARCHIVE_PATH="${WAL_ARCHIVE_PATH:-/var/lib/postgresql/wal-archive}"

compose() {
  docker compose -p "$COMPOSE_PROJECT_NAME" "$@"
}

# 目录名是时间戳，排序后第一个就是最老的基线
oldest_base=""
oldest_start=""
while IFS= read -r dir; do
  [[ -n "$dir" ]] || continue
  [[ -f "$dir/manifest.env" ]] || continue
  candidate="$(sed -n 's/^start_wal_file=//p' "$dir/manifest.env" | head -n1)"
  if [[ "$candidate" =~ ^[0-9A-F]{24}$ ]]; then
    oldest_base="$dir"
    oldest_start="$candidate"
    break
  fi
done < <(find "$PITR_BASE_BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' 2>/dev/null | sort)

if [[ -z "$oldest_base" ]]; then
  echo "拒绝清理：$PITR_BASE_BACKUP_DIR 下没有可用的基线备份。" >&2
  echo "没有基线时归档的 WAL 无法用于恢复；如确认要丢弃整个归档，请手动处理目录。" >&2
  exit 1
fi

echo "最早保留的基线: $oldest_base（起始 WAL $oldest_start）"

if [[ "$DRY_RUN" == "1" ]]; then
  # stdout 是待删除文件清单，stderr 是 keeping/removed 说明
  compose exec -T postgres pg_archivecleanup -n "$WAL_ARCHIVE_PATH" "$oldest_start"
  echo "以上为 DRY_RUN 结果，未删除任何文件。"
  exit 0
fi

if [[ "$CONFIRM_WAL_PRUNE" != "yes" ]]; then
  echo "将永久删除早于 $oldest_start 的 WAL 归档。" >&2
  echo "请先确认这些 WAL 已同步到异地，再设置 CONFIRM_WAL_PRUNE=yes 重跑；预览用 DRY_RUN=1。" >&2
  exit 1
fi

before_kb="$(compose exec -T postgres du -sk "$WAL_ARCHIVE_PATH" | awk '{print $1}')"
compose exec -T postgres pg_archivecleanup "$WAL_ARCHIVE_PATH" "$oldest_start"
after_kb="$(compose exec -T postgres du -sk "$WAL_ARCHIVE_PATH" | awk '{print $1}')"
echo "WAL 清理完成：$((before_kb - after_kb))KB（$before_kb → $after_kb）"
