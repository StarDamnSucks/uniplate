#!/usr/bin/env bash
set -euo pipefail
umask 077

file="${1:?用法: db-restore.sh <dump 文件>}"
if [[ "$file" != /* ]]; then
  file="$(pwd)/$file"
fi

cd "$(dirname "$0")/.."

if [[ "${CONFIRM_RESTORE:-}" != "yes" ]]; then
  echo "拒绝恢复：请先停 API，并设置 CONFIRM_RESTORE=yes" >&2
  exit 1
fi

if [[ ! -f "$file" ]]; then
  echo "dump 文件不存在: $file" >&2
  exit 1
fi

# 加密备份（*.age）先解密到 600 临时文件；后续校验/恢复全部复用原流程。
# 临时文件由 EXIT trap 清理，且最终 cleanup() 也会删除，避免中途替换 trap 后泄漏。
source_file="$file"
decrypted_tmp=""
trap 'if [[ -n "${decrypted_tmp:-}" ]]; then rm -f "$decrypted_tmp"; fi' EXIT
if [[ "$file" == *.age ]]; then
  if [[ -z "${BACKUP_AGE_IDENTITY_FILE:-}" ]]; then
    echo "恢复加密备份需要设置 BACKUP_AGE_IDENTITY_FILE（age 私钥文件）" >&2
    exit 1
  fi
  if ! command -v age >/dev/null 2>&1; then
    echo "缺少 age 命令，无法解密备份" >&2
    exit 1
  fi
  decrypted_tmp="$(mktemp "${TMPDIR:-/tmp}/uniplate-restore.XXXXXX")"
  age -d -i "$BACKUP_AGE_IDENTITY_FILE" -o "$decrypted_tmp" "$file"
  chmod 600 "$decrypted_tmp"
  file="$decrypted_tmp"
fi

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_DB="${POSTGRES_DB:-}"
POSTGRES_USER="${POSTGRES_USER:-}"

# 未显式指定时分别探测容器环境，避免多变量输出因缺失/换行错位
detected_user="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres printenv POSTGRES_USER 2>/dev/null || true)"
detected_db="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres printenv POSTGRES_DB 2>/dev/null || true)"
POSTGRES_USER="${POSTGRES_USER:-${detected_user:-uniplate}}"
POSTGRES_DB="${POSTGRES_DB:-${detected_db:-$POSTGRES_USER}}"

# 数据库名会拼入 SQL/DDL，必须先做白名单校验
if [[ ! "$POSTGRES_DB" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "拒绝恢复：非法数据库名 '$POSTGRES_DB'" >&2
  exit 1
fi

# 二次确认目标库名，避免在 prod 主机上把 POSTGRES_DB 拼错后直接覆盖
if [[ "${RESTORE_CONFIRM_DB:-}" != "$POSTGRES_DB" ]]; then
  echo "拒绝恢复：请设置 RESTORE_CONFIRM_DB=$POSTGRES_DB 以确认目标库" >&2
  exit 1
fi

psql_db() {
  local db="$1"
  shift
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

psql_admin() {
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 "$@"
}

# 固定使用容器内 pg_restore 校验（版本与数据库一致）；通过 stdin 完整读取且不连库
validate_dump() {
  local dump="$1"
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    pg_restore -f /dev/null < "$dump" >/dev/null 2>&1
}

echo "恢复目标: project=$COMPOSE_PROJECT_NAME db=$POSTGRES_DB user=$POSTGRES_USER"
echo "恢复文件: $source_file"
if [[ "$file" != "$source_file" ]]; then
  echo "已解密到临时文件: $file"
fi
echo "警告：请确认 API 已停止，避免恢复期间继续写入。" >&2

# 恢复期间 API 写入会落到旧库，切换后随旧库成为备份而无声丢失。
# 默认拒绝存在活动连接的目标库；确认已停止 API 后可显式跳过。
active_connections="$(
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -tAc \
    "SELECT count(*) FROM pg_stat_activity
      WHERE datname = '$POSTGRES_DB'
        AND pid <> pg_backend_pid()
        AND state IS DISTINCT FROM 'idle'"
)"
if [[ "${active_connections:-0}" != "0" && "${RESTORE_API_STOPPED:-}" != "1" ]]; then
  echo "拒绝恢复：目标库 '$POSTGRES_DB' 仍有 ${active_connections} 个活动连接。" >&2
  echo "请先停止 API；如确认应用已停止（仅剩连接池空闲连接），设置 RESTORE_API_STOPPED=1 后重试。" >&2
  exit 1
fi

# 恢复前完整读取校验，避免损坏文件破坏现有数据
if ! validate_dump "$file"; then
  echo "dump 校验失败: $file" >&2
  exit 1
fi

# 目标库必须已存在，避免 CREATE DATABASE 掩盖拼写错误
target_exists="$(
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname = '$POSTGRES_DB'"
)"
if [[ "$target_exists" != "1" ]]; then
  echo "目标库不存在: $POSTGRES_DB（请确认 POSTGRES_DB）" >&2
  exit 1
fi

# 非空库恢复需要额外确认，防止误覆盖已有业务数据
table_count="$(
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'"
)"
if [[ "${table_count:-0}" != "0" && "${RESTORE_ALLOW_NONEMPTY:-}" != "1" ]]; then
  echo "拒绝恢复：目标库 '$POSTGRES_DB' 非空（$table_count 张表）。" >&2
  echo "如确认覆盖，请额外设置 RESTORE_ALLOW_NONEMPTY=1" >&2
  exit 1
fi

timestamp="$(date +%Y%m%d%H%M%S)"
tmp_db="uniplate_restore_tmp_${timestamp}_$$"
# 备份库名受 63 字符限制，超长时截断目标名前缀
backup_suffix="_pre_${timestamp}"
backup_db="${POSTGRES_DB:0:$((63 - ${#backup_suffix}))}${backup_suffix}"

# 恢复状态机：
# - restoring：临时库尚未参与切换，退出时必须清理临时库；
# - switching：业务库已/正在改名，退出时必须尝试把备份库改回原名；
# - done：切换完成，临时库名已不存在。
phase="restoring"

database_exists() {
  local db="$1"
  [[ "$(psql_admin -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'" 2>/dev/null || true)" == "1" ]]
}

# 把切换阶段的业务库名恢复。返回 0 表示业务库已存在或已成功回滚。
rollback_switch() {
  if database_exists "$POSTGRES_DB"; then
    return 0
  fi
  if ! database_exists "$backup_db"; then
    echo "回滚失败：找不到业务库 '$POSTGRES_DB'，也找不到备份库 '$backup_db'。" >&2
    return 1
  fi
  if ! psql_admin -c "ALTER DATABASE \"$backup_db\" RENAME TO \"$POSTGRES_DB\""; then
    echo "回滚失败：无法把 '$backup_db' 改回 '$POSTGRES_DB'。" >&2
    return 1
  fi
  echo "已回滚：业务库 '$POSTGRES_DB' 已恢复（原库内容）。" >&2
  return 0
}

cleanup() {
  local status=$?
  if [[ -n "${decrypted_tmp:-}" ]]; then
    rm -f "$decrypted_tmp"
  fi
  if [[ "$phase" == "switching" ]]; then
    if rollback_switch; then
      # 回滚后临时库仍可保留，便于人工排查；若临时库已被改名则不存在。
      if database_exists "$tmp_db"; then
        echo "临时恢复库保留在: $tmp_db（确认不再需要后可手动 DROP DATABASE）" >&2
      fi
    else
      echo "请手工执行: ALTER DATABASE \"$backup_db\" RENAME TO \"$POSTGRES_DB\";" >&2
    fi
  elif [[ "$phase" == "restoring" && -n "${tmp_db:-}" ]]; then
    psql_admin -c "DROP DATABASE IF EXISTS \"$tmp_db\" WITH (FORCE)" >/dev/null 2>&1 || true
  fi
  return "$status"
}
trap cleanup EXIT
# 信号只负责退出，统一由 EXIT trap 按当前阶段回滚/清理
trap 'exit 130' INT
trap 'exit 143' TERM

# 1) 恢复到临时库；目标库此阶段完全不受影响
echo "创建临时恢复库: $tmp_db"
psql_admin -c "CREATE DATABASE \"$tmp_db\""

echo "在临时库创建扩展: citext / pg_trgm"
psql_db "$tmp_db" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
SQL

echo "恢复到临时库..."
docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$tmp_db" \
  --single-transaction --exit-on-error < "$file"

# 2) 恢复成功后切换：目标库重命名为备份库，临时库重命名为目标库。
# 进入 switching 后，任何退出（含 SIGINT/SIGTERM）都会由 EXIT trap 把备份库
# 改回原名，且不会 DROP 已恢复的临时库。
echo "切换数据库: $POSTGRES_DB -> $backup_db, $tmp_db -> $POSTGRES_DB"
docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
  psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c \
  "SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity
    WHERE datname IN ('$POSTGRES_DB', '$tmp_db')
      AND pid <> pg_backend_pid()" >/dev/null

phase="switching"
psql_admin -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO \"$backup_db\""
if ! psql_admin -c "ALTER DATABASE \"$tmp_db\" RENAME TO \"$POSTGRES_DB\""; then
  echo "切换失败，正在回滚到原库..." >&2
  if rollback_switch; then
    exit 1
  fi
  # 回滚也可能失败（连接占用/权限）：必须显式确认业务库存在，
  # 否则 API 重启会因 database 不存在而全站不可用。
  echo "回滚失败：业务库 '$POSTGRES_DB' 当前不存在。" >&2
  echo "原库当前名称: $backup_db" >&2
  echo "临时恢复库: $tmp_db" >&2
  echo "请手工执行: ALTER DATABASE \"$backup_db\" RENAME TO \"$POSTGRES_DB\";" >&2
  exit 1
fi

# 第二次改名成功：业务库名已恢复，trap 不再回滚或清理临时库
phase="done"
tmp_db=""

echo "恢复完成；原库已保留为备份库: $backup_db"
echo "验证业务正常后可手动删除: DROP DATABASE \"$backup_db\";"
echo "如备份来自旧版本，请执行 pnpm -F @uniplate/database migrate:deploy，"
echo "新链中的 20260626000000_backfill_legacy_authz 会自动回填旧角色/部门授权，"
echo "然后执行 pnpm check:db-catalog 并重启 API"
echo "角色分离部署还需执行 scripts/setup-db-roles.sql 或确认库级/表级 GRANT 已恢复"
