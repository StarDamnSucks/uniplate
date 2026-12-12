#!/usr/bin/env bash
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_DB="${POSTGRES_DB:-}"
POSTGRES_USER="${POSTGRES_USER:-}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
BACKUP_GLOBALS="${BACKUP_GLOBALS:-false}"
# 保留天数：0 表示不自动清理；默认 30 天，避免长期运行打满磁盘
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"

# 未显式指定时分别探测容器环境，避免多变量输出因缺失/换行错位
detected_user="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres printenv POSTGRES_USER 2>/dev/null || true)"
detected_db="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres printenv POSTGRES_DB 2>/dev/null || true)"
POSTGRES_USER="${POSTGRES_USER:-${detected_user:-uniplate}}"
POSTGRES_DB="${POSTGRES_DB:-${detected_db:-$POSTGRES_USER}}"

# 库名会拼进备份文件名，必须先做标识符白名单校验，避免 ../ 逃逸备份目录
if [[ ! "$POSTGRES_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "非法数据库名: $POSTGRES_DB（只允许字母、数字、下划线，且不能以数字开头）" >&2
  exit 1
fi

# 固定使用容器内 pg_restore 校验（版本与数据库一致）；通过 stdin 完整读取且不连库
validate_dump() {
  local dump="$1"
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    pg_restore -f /dev/null < "$dump" >/dev/null 2>&1
}

mkdir -p "$BACKUP_DIR"
# 备份目录包含数据库快照，统一收紧到仅属主可访问
chmod 700 "$BACKUP_DIR"

# 空间预检：pg_dump 压缩后通常更小，这里按数据库大小 + 20% 余量保守估算，
# 避免磁盘写满时把旧备份挤成 0 字节文件。
db_size_bytes="$(
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -tAc \
    "SELECT pg_database_size('$POSTGRES_DB')"
)"
available_kb="$(df -Pk "$BACKUP_DIR" | awk 'NR == 2 {print $4}')"
required_kb=$(( (${db_size_bytes:-0} / 1024) * 12 / 10 + 1024 ))
if [[ -n "$available_kb" && "$available_kb" -lt "$required_kb" ]]; then
  echo "拒绝备份：$BACKUP_DIR 剩余空间 ${available_kb}KB，低于预估需求 ${required_kb}KB" >&2
  exit 1
fi

stamp="$(date +%Y%m%d-%H%M%S)"
file="$BACKUP_DIR/${POSTGRES_DB}-${stamp}.dump"
tmp="$file.tmp"
cleanup=("$tmp")
trap 'rm -f "${cleanup[@]}"' EXIT

echo "备份目标: project=$COMPOSE_PROJECT_NAME db=$POSTGRES_DB user=$POSTGRES_USER"

docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$tmp"

# 完整读取校验，避免只读 TOC 无法发现数据截断
if ! validate_dump "$tmp"; then
  mv "$tmp" "$file.failed"
  echo "dump 校验失败，已保留: $file.failed" >&2
  exit 1
fi

chmod 600 "$tmp"
mv "$tmp" "$file"

echo "备份完成: $file"

if [[ "$BACKUP_GLOBALS" == "true" ]]; then
  globals="$BACKUP_DIR/${POSTGRES_DB}-${stamp}.globals.sql"
  gtmp="$globals.tmp"
  cleanup+=("$gtmp")

  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    pg_dumpall -U "$POSTGRES_USER" --globals-only > "$gtmp"

  if [[ ! -s "$gtmp" ]]; then
    # 主 dump 已落盘且校验通过：这里失败不应让监控误判「整次备份失败」，
    # 否则保留策略不执行、旧备份堆积，真正的故障反而被掩盖。
    echo "警告：主 dump 备份成功，但 globals 导出为空（跳过 globals 文件）" >&2
    rm -f "$gtmp"
  else
    chmod 600 "$gtmp"
    mv "$gtmp" "$globals"
    echo "globals 备份完成: $globals"
  fi
fi

# 保留策略：仅清理本库的备份产物，避免误删同目录其他项目文件。
# 0 表示保留全部（由外部归档/清理策略接管）。
if [[ "$BACKUP_RETENTION_DAYS" =~ ^[0-9]+$ && "$BACKUP_RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name "${POSTGRES_DB}-*.dump" \
       -o -name "${POSTGRES_DB}-*.dump.failed" \
       -o -name "${POSTGRES_DB}-*.globals.sql" \
       -o -name "${POSTGRES_DB}-*.tmp" \) \
    -mtime +"$BACKUP_RETENTION_DAYS" -print -delete \
    | sed 's/^/已清理过期备份: /'
fi
