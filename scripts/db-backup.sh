#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib/backup.sh
source "$SCRIPT_DIR/lib/backup.sh"

cd "$SCRIPT_DIR/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_DB="${POSTGRES_DB:-}"
POSTGRES_USER="${POSTGRES_USER:-}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
BACKUP_GLOBALS="${BACKUP_GLOBALS:-false}"
# 保留天数：0 表示不自动清理；默认 30 天，避免长期运行打满磁盘
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
# 加密与异地保存：配置后备份产物先加密再上传，本地只保留密文
BACKUP_ENCRYPTION_RECIPIENT="${BACKUP_ENCRYPTION_RECIPIENT:-}"
BACKUP_UPLOAD_REMOTE="${BACKUP_UPLOAD_REMOTE:-}"
BACKUP_REMOTE_RETENTION_DAYS="${BACKUP_REMOTE_RETENTION_DAYS:-$BACKUP_RETENTION_DAYS}"
BACKUP_ALLOW_UNENCRYPTED_REMOTE="${BACKUP_ALLOW_UNENCRYPTED_REMOTE:-false}"

# 工具预检放在访问数据库之前：配置了能力却没装工具时应立刻失败，而不是
# 备份跑完一半才在上传阶段报错。
if [[ -n "$BACKUP_ENCRYPTION_RECIPIENT" ]] && ! command -v age >/dev/null 2>&1; then
  echo "拒绝备份：设置了 BACKUP_ENCRYPTION_RECIPIENT 但未安装 age" >&2
  exit 1
fi
if [[ -n "$BACKUP_UPLOAD_REMOTE" ]] && ! command -v rclone >/dev/null 2>&1; then
  echo "拒绝备份：设置了 BACKUP_UPLOAD_REMOTE 但未安装 rclone" >&2
  exit 1
fi
if [[ -n "$BACKUP_UPLOAD_REMOTE" && -z "$BACKUP_ENCRYPTION_RECIPIENT" \
      && "$BACKUP_ALLOW_UNENCRYPTED_REMOTE" != "true" ]]; then
  echo "拒绝备份：异地保存必须先加密。请设置 BACKUP_ENCRYPTION_RECIPIENT；" >&2
  echo "若远端本身已是加密存储（如 rclone crypt），显式设置 BACKUP_ALLOW_UNENCRYPTED_REMOTE=true" >&2
  exit 1
fi

# 失败/中断统一出口：保留现场、发告警、更新指标，再原样返回退出码。
started_at="$(backup_now_epoch)"
backup_finished=0
backup_error_context=""
artifacts=()
cleanup=()
backup_exit() {
  local status=$?
  trap - EXIT INT TERM ERR
  if [[ ${#cleanup[@]} -gt 0 ]]; then
    rm -f "${cleanup[@]}" || true
  fi
  if [[ "$backup_finished" -ne 1 && "$status" -ne 0 ]]; then
    local duration=$(( $(backup_now_epoch) - started_at ))
    backup_notify_failure \
      "数据库 ${POSTGRES_DB:-?} 备份失败${backup_error_context:+（$backup_error_context）}，退出码 $status" \
      || true
    backup_write_metrics 0 "$duration" || true
  fi
  exit "$status"
}
trap backup_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'backup_error_context="命令失败: $BASH_COMMAND"' ERR

# 把产物按需加密，记录最终文件名供上传与成功状态使用。
prepare_artifact() {
  local path="$1"
  local final="$path"
  if [[ -n "$BACKUP_ENCRYPTION_RECIPIENT" ]]; then
    final="$path.age"
    cleanup+=("$final.tmp")
    rm -f "$final.tmp"
    age -r "$BACKUP_ENCRYPTION_RECIPIENT" -o "$final.tmp" "$path"
    chmod 600 "$final.tmp"
    mv "$final.tmp" "$final"
    rm -f "$path"
    echo "已加密备份: $final"
  fi
  artifacts+=("$final")
}

# 上传到异地对象存储（rclone 支持 S3/OSS/COS 等），并按保留期清理远端。
upload_artifacts() {
  [[ -n "$BACKUP_UPLOAD_REMOTE" ]] || return 0
  local remote="${BACKUP_UPLOAD_REMOTE%/}" artifact name
  for artifact in "${artifacts[@]}"; do
    name="$(basename "$artifact")"
    echo "上传异地备份: $remote/$name"
    rclone copyto --checksum "$artifact" "$remote/$name"
  done
  if [[ "$BACKUP_REMOTE_RETENTION_DAYS" =~ ^[0-9]+$ && "$BACKUP_REMOTE_RETENTION_DAYS" -gt 0 ]]; then
    rclone delete "$remote" --include "${POSTGRES_DB}-*.dump*" \
      --min-age "${BACKUP_REMOTE_RETENTION_DAYS}d" -v
    rclone delete "$remote" --include "${POSTGRES_DB}-*.globals.sql*" \
      --min-age "${BACKUP_REMOTE_RETENTION_DAYS}d" -v
  fi
}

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

echo "本地备份完成: $file"
prepare_artifact "$file"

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
    prepare_artifact "$globals"
  fi
fi

# 先传异地再跑本地保留策略：上传失败时本地新备份仍在，便于排查重试。
upload_artifacts

# 保留策略：仅清理本库的备份产物，避免误删同目录其他项目文件。
# 0 表示保留全部（由外部归档/清理策略接管）。
if [[ "$BACKUP_RETENTION_DAYS" =~ ^[0-9]+$ && "$BACKUP_RETENTION_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name "${POSTGRES_DB}-*.dump" \
       -o -name "${POSTGRES_DB}-*.dump.age" \
       -o -name "${POSTGRES_DB}-*.dump.failed" \
       -o -name "${POSTGRES_DB}-*.dump.failed.age" \
       -o -name "${POSTGRES_DB}-*.globals.sql" \
       -o -name "${POSTGRES_DB}-*.globals.sql.age" \
       -o -name "${POSTGRES_DB}-*.tmp" \) \
    -mtime +"$BACKUP_RETENTION_DAYS" -print -delete \
    | sed 's/^/已清理过期备份: /'
fi

artifact_list="$(printf '%s ' "${artifacts[@]}")"
artifact_list="${artifact_list% }"
duration=$(( $(backup_now_epoch) - started_at ))
backup_record_success "$artifact_list"
backup_notify_success "数据库 ${POSTGRES_DB} 备份成功: ${artifact_list}" || true
backup_write_metrics 1 "$duration" || true
backup_finished=1

echo "备份完成（耗时 ${duration}s）: ${artifact_list}"
echo "最近成功时间已记录: $(backup_state_file)"
