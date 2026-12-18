#!/usr/bin/env bash
# 基线备份（pg_basebackup）：时间点恢复（PITR）的起点。
#
# 逻辑备份（db-backup.sh）只能回到 dump 落盘的那一刻；基线备份 + WAL 归档
# 才能恢复到基线之后的任意时间点。基线目录默认 backups/pitr/base，
# 保留期内的每一份基线都对应一段可恢复的 WAL 范围。
#
# 环境变量：
#   COMPOSE_PROJECT_NAME       compose 项目名，默认 uniplate
#   POSTGRES_USER/POSTGRES_DB   缺省从 postgres 容器环境探测
#   PITR_BASE_BACKUP_DIR       基线目录，默认 backups/pitr/base
#   PITR_BASE_RETENTION_DAYS   基线保留天数，默认 14；0 表示不清理
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_USER="${POSTGRES_USER:-}"
POSTGRES_DB="${POSTGRES_DB:-}"
PITR_BASE_BACKUP_DIR="${PITR_BASE_BACKUP_DIR:-backups/pitr/base}"
PITR_BASE_RETENTION_DAYS="${PITR_BASE_RETENTION_DAYS:-14}"

compose() {
  docker compose -p "$COMPOSE_PROJECT_NAME" "$@"
}

# 未显式指定时分别探测容器环境，避免多变量输出因缺失/换行错位
detected_user="$(compose exec -T postgres printenv POSTGRES_USER 2>/dev/null || true)"
detected_db="$(compose exec -T postgres printenv POSTGRES_DB 2>/dev/null || true)"
POSTGRES_USER="${POSTGRES_USER:-${detected_user:-uniplate}}"
POSTGRES_DB="${POSTGRES_DB:-${detected_db:-$POSTGRES_USER}}"

if [[ ! "$POSTGRES_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "非法数据库名: $POSTGRES_DB（只允许字母、数字、下划线，且不能以数字开头）" >&2
  exit 1
fi

# archive_mode 关闭时，备份出来的簇无法做 PITR，而且 WAL 可能在备份期间被
# 回收；与其拿到一份「看起来成功」的基线，不如直接拒绝。
archive_mode="$(compose exec -T postgres psql -U "$POSTGRES_USER" -d postgres -tAc 'SHOW archive_mode' | tr -d '[:space:]')"
if [[ "$archive_mode" != "on" ]]; then
  echo "拒绝基线备份：archive_mode=${archive_mode:-未知}（需要 on）。" >&2
  echo "请使用 docker-compose.prod.yml 的 postgres（已启用 WAL 归档），或先开启归档。" >&2
  exit 1
fi

mkdir -p "$PITR_BASE_BACKUP_DIR"
# 基线包含全库数据，目录只允许属主访问
chmod 700 "$PITR_BASE_BACKUP_DIR"

# 空间预检：整簇大小 + WAL 余量 + 20%，避免写满磁盘把旧基线挤成半截文件
cluster_size_bytes="$(
  compose exec -T postgres psql -U "$POSTGRES_USER" -d postgres -tAc \
    "SELECT coalesce(sum(pg_database_size(datname)), 0) FROM pg_database WHERE datallowconn"
)"
available_kb="$(df -Pk "$PITR_BASE_BACKUP_DIR" | awk 'NR == 2 {print $4}')"
required_kb=$(( (${cluster_size_bytes:-0} / 1024) * 12 / 10 + 262144 ))
if [[ -n "$available_kb" && "$available_kb" -lt "$required_kb" ]]; then
  echo "拒绝基线备份：$PITR_BASE_BACKUP_DIR 剩余空间 ${available_kb}KB，低于预估需求 ${required_kb}KB" >&2
  exit 1
fi

stamp="$(date +%Y%m%d-%H%M%S)"
final="$PITR_BASE_BACKUP_DIR/$stamp"
tmp="$PITR_BASE_BACKUP_DIR/.$stamp.tmp"
container_tmp="/tmp/uniplate-basebackup-$stamp-$$"

cleanup() {
  rm -rf "$tmp"
  compose exec -T postgres rm -rf "$container_tmp" >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p "$tmp"
compose exec -T postgres rm -rf "$container_tmp"
echo "开始基线备份: project=$COMPOSE_PROJECT_NAME user=$POSTGRES_USER"
# -X stream：备份期间并行流式传输所需 WAL，避免 -X fetch 在备份末尾
# 回头找 WAL 时发现已被归档并回收。
compose exec -T postgres pg_basebackup \
  -U "$POSTGRES_USER" -D "$container_tmp" -X stream -Fp -l "uniplate-$stamp"

# 按备份清单逐文件校验，截断或损坏的基线不能进入保留集
compose exec -T postgres pg_verifybackup "$container_tmp"

# 从容器拷出。tar 由宿主用户解包，文件归属正确，后续恢复脚本可直接 bind mount。
compose exec -T postgres tar -C "$container_tmp" -cf - . | tar -C "$tmp" -xf -

# 起始 WAL 段：WAL 保留策略只允许清理比它更早的段
start_wal_file="$(
  awk -F'[()]' '/^START WAL LOCATION:/ {print $2}' "$tmp/backup_label" 2>/dev/null | awk '{print $2}'
)"
if [[ ! "$start_wal_file" =~ ^[0-9A-F]{24}$ ]]; then
  echo "解析 backup_label 失败，无法确定起始 WAL 段: '${start_wal_file}'" >&2
  exit 1
fi

postgres_version="$(compose exec -T postgres psql -U "$POSTGRES_USER" -d postgres -tAc 'SHOW server_version' | tr -d '[:space:]')"
size_kb="$(du -sk "$tmp" | awk '{print $1}')"
{
  echo "stamp=$stamp"
  echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "start_wal_file=$start_wal_file"
  echo "postgres_version=$postgres_version"
  echo "size_kb=$size_kb"
} > "$tmp/manifest.env"

mv "$tmp" "$final"
echo "基线备份完成: $final"
echo "起始 WAL: $start_wal_file；大小: ${size_kb}KB；PostgreSQL $postgres_version"

# 保留策略：按时间戳目录名排序，永远保留最新一份。
# 删除旧基线后，db:wal:prune 才能安全清理更早的 WAL。
if [[ "$PITR_BASE_RETENTION_DAYS" =~ ^[0-9]+$ && "$PITR_BASE_RETENTION_DAYS" -gt 0 ]]; then
  dirs=()
  while IFS= read -r dir; do
    [[ -n "$dir" ]] && dirs+=("$dir")
  done < <(find "$PITR_BASE_BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' | sort)
  count=${#dirs[@]}
  for ((i = 0; i < count - 1; i++)); do
    dir="${dirs[$i]}"
    if [[ -n "$(find "$dir" -maxdepth 0 -mtime +"$PITR_BASE_RETENTION_DAYS")" ]]; then
      echo "清理过期基线: $dir"
      rm -rf -- "$dir"
    fi
  done
  # 上次中断留下的临时目录（逐个显式删除，不使用 find -exec）
  while IFS= read -r stale; do
    [[ -n "$stale" ]] || continue
    echo "清理残留临时目录: $stale"
    rm -rf -- "$stale"
  done < <(find "$PITR_BASE_BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '.*.tmp' -mtime +1)
fi

echo "提示：确认 WAL 已同步到异地后，可执行 pnpm db:wal:prune 清理旧段（先 DRY_RUN=1 预览）。"
