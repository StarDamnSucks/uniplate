#!/usr/bin/env bash
# 恢复演练：把备份恢复到一个一次性数据库，做基本校验后删除。
#
# 不碰业务库、不需要停 API，适合定时演练「备份真的能恢复」。
# 支持加密备份（*.age + BACKUP_AGE_IDENTITY_FILE）。
#
# 用法: bash scripts/db-restore-drill.sh backups/<db>-<ts>.dump[.age]
#   DRILL_KEEP=1          保留演练库（默认校验后删除）
#   DRILL_VERIFY_SQL=...  额外的校验 SQL（在演练库执行）
set -euo pipefail
umask 077

file="${1:?用法: db-restore-drill.sh <dump 文件> [-- 额外 psql 参数]}"
if [[ "$file" != /* ]]; then
  file="$(pwd)/$file"
fi
if [[ ! -f "$file" ]]; then
  echo "dump 文件不存在: $file" >&2
  exit 1
fi

cd "$(dirname "$0")/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_USER="${POSTGRES_USER:-}"
detected_user="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres printenv POSTGRES_USER 2>/dev/null || true)"
POSTGRES_USER="${POSTGRES_USER:-${detected_user:-uniplate}}"

source_file="$file"
tmp_file=""
if [[ "$file" == *.age ]]; then
  if [[ -z "${BACKUP_AGE_IDENTITY_FILE:-}" ]]; then
    echo "恢复加密备份需要设置 BACKUP_AGE_IDENTITY_FILE（age 私钥文件）" >&2
    exit 1
  fi
  if ! command -v age >/dev/null 2>&1; then
    echo "缺少 age 命令，无法解密备份" >&2
    exit 1
  fi
  tmp_file="$(mktemp "${TMPDIR:-/tmp}/uniplate-drill.XXXXXX")"
  age -d -i "$BACKUP_AGE_IDENTITY_FILE" -o "$tmp_file" "$file"
  chmod 600 "$tmp_file"
  file="$tmp_file"
fi

# 校验失败会早于下面的 cleanup trap 退出；先兜住解密临时文件。
trap 'if [[ -n "${tmp_file:-}" ]]; then rm -f "$tmp_file"; fi' EXIT

psql_admin() {
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 "$@"
}

psql_db() {
  local db="$1"
  shift
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "$POSTGRES_USER" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

# 完整读取校验，避免损坏/截断的 dump 建出一半的演练库。
if ! docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
      pg_restore -f /dev/null < "$file" >/dev/null 2>&1; then
  echo "dump 校验失败: $source_file" >&2
  exit 1
fi

drill_db="uniplate_drill_$(date +%Y%m%d%H%M%S)_$$"
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "${tmp_file:-}" ]]; then
    rm -f "$tmp_file"
  fi
  if [[ -n "${drill_db:-}" ]]; then
    if [[ "${DRILL_KEEP:-0}" == "1" ]]; then
      echo "保留演练库供排查: $drill_db" >&2
    else
      psql_admin -c "DROP DATABASE IF EXISTS \"$drill_db\" WITH (FORCE)" >/dev/null 2>&1 || true
    fi
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "恢复演练: dump=$source_file 临时库=$drill_db user=$POSTGRES_USER"
psql_admin -c "CREATE DATABASE \"$drill_db\""
psql_db "$drill_db" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
SQL

docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$drill_db" \
  --single-transaction --exit-on-error < "$file"

table_count="$(psql_db "$drill_db" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
if [[ "${table_count:-0}" -le 0 ]]; then
  echo "恢复演练失败：演练库里没有任何 public 表" >&2
  exit 1
fi

if [[ "$(psql_db "$drill_db" -tAc "SELECT to_regclass('public.sys_user')")" == "sys_user" ]]; then
  user_count="$(psql_db "$drill_db" -tAc "SELECT count(*) FROM sys_user")"
  echo "恢复演练校验通过：public 表 ${table_count} 张，sys_user ${user_count} 行"
else
  echo "恢复演练校验通过：public 表 ${table_count} 张（非 Uniplate 库，跳过 sys_user 检查）"
fi

if [[ -n "${DRILL_VERIFY_SQL:-}" ]]; then
  echo "执行额外校验 SQL: $DRILL_VERIFY_SQL"
  psql_db "$drill_db" -c "$DRILL_VERIFY_SQL"
fi
