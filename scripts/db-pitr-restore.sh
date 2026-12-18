#!/usr/bin/env bash
# 从基线备份 + WAL 归档恢复到指定时间点，并在临时 postgres 实例里验证。
#
# 不会触碰生产数据卷：恢复写进独立的临时卷，临时实例只绑定 127.0.0.1，
# 恢复完成（promote）后保留现场供人工核对，再由运维决定是否切换。
#
# 用法:
#   db-pitr-restore.sh --time '2026-12-18 20:30:00+08'
#   db-pitr-restore.sh --name before-bad-migration --base backups/pitr/base/20261218-203000
#   db-pitr-restore.sh --lsn 0/1A000000 --check-sql 'SELECT count(*) FROM sys_user'
#
# 选项:
#   --time/--name/--lsn/--xid  四选一：恢复目标（时间、restore point 名、LSN、事务号）
#   --base <目录>             基线目录，默认最新一份
#   --port <端口>             临时实例端口，默认 55432（只绑定 127.0.0.1）
#   --check-sql <SQL>         恢复完成后执行的验证 SQL
#   --db <库名>               验证 SQL 所在库，默认从原 postgres 容器环境探测
#   --timeout <秒>            等待恢复完成的上限，默认 900
#   --cleanup                 验证通过后删除临时容器与数据卷（默认保留）
#
# 环境变量:
#   COMPOSE_PROJECT_NAME      compose 项目名，默认 uniplate
#   POSTGRES_USER/POSTGRES_DB  缺省从 postgres 容器环境探测
#   POSTGRES_WAL_ARCHIVE_DIR  宿主 WAL 归档目录，默认 backups/wal-archive
#   PITR_BASE_BACKUP_DIR     基线目录，默认 backups/pitr/base
#   PITR_POSTGRES_REF        临时实例镜像（默认取运行中 postgres 容器的镜像）
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."

COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
POSTGRES_USER="${POSTGRES_USER:-}"
POSTGRES_DB="${POSTGRES_DB:-}"
POSTGRES_WAL_ARCHIVE_DIR="${POSTGRES_WAL_ARCHIVE_DIR:-backups/wal-archive}"
PITR_BASE_BACKUP_DIR="${PITR_BASE_BACKUP_DIR:-backups/pitr/base}"
PITR_PORT="${PITR_PORT:-55432}"
PITR_TIMEOUT_SECONDS="${PITR_TIMEOUT_SECONDS:-900}"

usage() {
  # 只打印文件头的注释块，避免把 set -e 之类的代码一起输出
  awk 'NR > 1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "$0"
}

compose() {
  docker compose -p "$COMPOSE_PROJECT_NAME" "$@"
}

target_time=""
target_name=""
target_lsn=""
target_xid=""
base_dir=""
check_sql=""
check_db=""
cleanup="0"
port="$PITR_PORT"
timeout_seconds="$PITR_TIMEOUT_SECONDS"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --time) target_time="${2:?--time 需要参数}"; shift 2 ;;
    --name) target_name="${2:?--name 需要参数}"; shift 2 ;;
    --lsn) target_lsn="${2:?--lsn 需要参数}"; shift 2 ;;
    --xid) target_xid="${2:?--xid 需要参数}"; shift 2 ;;
    --base) base_dir="${2:?--base 需要参数}"; shift 2 ;;
    --port) port="${2:?--port 需要参数}"; shift 2 ;;
    --check-sql) check_sql="${2:?--check-sql 需要参数}"; shift 2 ;;
    --db) check_db="${2:?--db 需要参数}"; shift 2 ;;
    --timeout) timeout_seconds="${2:?--timeout 需要参数}"; shift 2 ;;
    --cleanup) cleanup="1"; shift ;;
    -h | --help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage >&2; exit 2 ;;
  esac
done

targets=0
[[ -n "$target_time" ]] && targets=$((targets + 1))
[[ -n "$target_name" ]] && targets=$((targets + 1))
[[ -n "$target_lsn" ]] && targets=$((targets + 1))
[[ -n "$target_xid" ]] && targets=$((targets + 1))
if [[ "$targets" -ne 1 ]]; then
  echo "必须且只能指定一个恢复目标（--time / --name / --lsn / --xid）" >&2
  exit 2
fi

if [[ ! "$port" =~ ^[0-9]+$ ]] || ((port < 1 || port > 65535)); then
  echo "非法端口: $port" >&2
  exit 2
fi
if [[ ! "$timeout_seconds" =~ ^[0-9]+$ ]] || ((timeout_seconds < 1)); then
  echo "非法超时: $timeout_seconds" >&2
  exit 2
fi

# 目标值会原样写进 postgresql.auto.conf 的单引号字符串，必须在这里拒绝注入
reject_unsafe() {
  local value="$1" label="$2"
  if [[ -z "$value" || "$value" == *"'"* || "$value" =~ [[:cntrl:]] ]]; then
    echo "$label 含非法字符（空、单引号或控制字符）: $value" >&2
    exit 2
  fi
}

if [[ -n "$target_time" ]]; then
  reject_unsafe "$target_time" "--time"
  if [[ ! "$target_time" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?)?([+-][0-9]{2}(:?[0-9]{2})?|Z)?$ ]]; then
    echo "无法识别的时间格式: $target_time（示例：'2026-12-18 20:30:00+08'）" >&2
    exit 2
  fi
  if [[ ! "$target_time" =~ ([+-][0-9]{2}(:?[0-9]{2})?|Z)$ ]]; then
    echo "警告：--time 未带时区偏移，将按恢复实例的 timezone 解释。" >&2
  fi
fi
if [[ -n "$target_name" ]]; then
  reject_unsafe "$target_name" "--name"
  if [[ ! "$target_name" =~ ^[A-Za-z0-9_.:-]+$ ]]; then
    echo "restore point 名只允许字母、数字、下划线、点、冒号、连字符: $target_name" >&2
    exit 2
  fi
fi
if [[ -n "$target_lsn" ]]; then
  if [[ ! "$target_lsn" =~ ^[0-9A-Fa-f]+/[0-9A-Fa-f]+$ ]]; then
    echo "非法 LSN: $target_lsn（示例：0/1A000000）" >&2
    exit 2
  fi
fi
if [[ -n "$target_xid" ]]; then
  if [[ ! "$target_xid" =~ ^[0-9]+$ ]]; then
    echo "非法事务号: $target_xid" >&2
    exit 2
  fi
fi

# 基线：默认最新一份
if [[ -z "$base_dir" ]]; then
  base_dir="$(find "$PITR_BASE_BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' 2>/dev/null | sort | tail -n1)"
fi
if [[ -z "$base_dir" || ! -f "$base_dir/PG_VERSION" || ! -f "$base_dir/backup_label" ]]; then
  echo "找不到可用的基线备份: ${base_dir:-$PITR_BASE_BACKUP_DIR 下没有}" >&2
  echo "先执行 pnpm db:basebackup。" >&2
  exit 1
fi
base_dir="$(cd "$base_dir" && pwd)"

if [[ ! -d "$POSTGRES_WAL_ARCHIVE_DIR" ]]; then
  echo "WAL 归档目录不存在: $POSTGRES_WAL_ARCHIVE_DIR" >&2
  exit 1
fi
wal_dir="$(cd "$POSTGRES_WAL_ARCHIVE_DIR" && pwd)"

# 原容器还在时，从它的环境与镜像取用户/库/镜像，保证临时实例与生产一致
pg_container="$(compose ps -aq postgres 2>/dev/null | head -n1 || true)"
postgres_ref=""
if [[ -n "$pg_container" ]]; then
  container_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$pg_container" 2>/dev/null || true)"
  POSTGRES_USER="${POSTGRES_USER:-$(printf '%s\n' "$container_env" | sed -n 's/^POSTGRES_USER=//p' | head -n1)}"
  POSTGRES_DB="${POSTGRES_DB:-$(printf '%s\n' "$container_env" | sed -n 's/^POSTGRES_DB=//p' | head -n1)}"
  postgres_ref="$(docker inspect --format '{{.Config.Image}}' "$pg_container" 2>/dev/null || true)"
fi
POSTGRES_USER="${POSTGRES_USER:-uniplate}"
POSTGRES_DB="${POSTGRES_DB:-$POSTGRES_USER}"
check_db="${check_db:-$POSTGRES_DB}"
# 兜底镜像与 docker-compose.prod.yml 的 postgres 保持一致（digest 固定）
postgres_ref="${postgres_ref:-${PITR_POSTGRES_REF:-postgres:16-alpine3.22@sha256:786dab398303b8ce7cb76b407bb21ef2e4dfbbbd4c6abcf3d29b3130467ffdbc}}"

if docker ps -q --filter "publish=$port" | grep -q .; then
  echo "端口 $port 已被占用，请用 --port 指定其它端口" >&2
  exit 1
fi

stamp="$(date +%Y%m%d-%H%M%S)"
container="uniplate-pitr-$stamp"
volume="uniplate-pitr-$stamp-data"

if docker container inspect "$container" >/dev/null 2>&1 || docker volume inspect "$volume" >/dev/null 2>&1; then
  echo "临时容器或数据卷已存在: $container / $volume" >&2
  exit 1
fi

echo "基线: $base_dir"
echo "WAL 归档: $wal_dir"
echo "临时实例: $container（127.0.0.1:$port），数据卷: $volume"

conf="$(mktemp)"
trap 'rm -f "$conf"' EXIT
{
  echo "# 由 scripts/db-pitr-restore.sh 生成"
  echo "restore_command = 'cp /var/lib/postgresql/wal-archive/%f %p'"
  if [[ -n "$target_time" ]]; then
    echo "recovery_target_time = '$target_time'"
  elif [[ -n "$target_name" ]]; then
    echo "recovery_target_name = '$target_name'"
  elif [[ -n "$target_lsn" ]]; then
    echo "recovery_target_lsn = '$target_lsn'"
  else
    echo "recovery_target_xid = '$target_xid'"
  fi
  echo "recovery_target_action = 'promote'"
  echo "recovery_target_inclusive = on"
} > "$conf"

docker volume create "$volume" >/dev/null

# 展开基线并写入恢复配置。helper 容器以 root 运行，负责把文件交给 postgres 用户。
echo "展开基线到临时卷..."
docker run --rm -i \
  --entrypoint /bin/sh \
  -v "$base_dir:/backup:ro" \
  -v "$volume:/target" \
  -v "$conf:/tmp/pitr-recovery.conf:ro" \
  "$postgres_ref" -c '
    set -eu
    cp -a /backup/. /target/
    chown -R postgres:postgres /target
    chmod 700 /target
    cat /tmp/pitr-recovery.conf >> /target/postgresql.auto.conf
    touch /target/recovery.signal
    chown postgres:postgres /target/postgresql.auto.conf /target/recovery.signal
  '

echo "启动临时实例并回放 WAL..."
docker run -d --name "$container" \
  -p "127.0.0.1:$port:5432" \
  -v "$volume:/var/lib/postgresql/data" \
  -v "$wal_dir:/var/lib/postgresql/wal-archive:ro" \
  "$postgres_ref" postgres -c archive_mode=off >/dev/null

deadline=$((SECONDS + timeout_seconds))
ready="0"
while ((SECONDS < deadline)); do
  status="$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || echo missing)"
  if [[ "$status" == "exited" || "$status" == "dead" || "$status" == "missing" ]]; then
    echo "恢复实例已退出，日志尾部：" >&2
    docker logs "$container" 2>&1 | tail -n 40 >&2 || true
    echo "现场已保留：容器 $container，数据卷 $volume" >&2
    echo "排查后清理：docker rm -f $container && docker volume rm $volume" >&2
    exit 1
  fi
  logs="$(docker logs "$container" 2>&1 || true)"
  if grep -q "database system is ready to accept connections" <<<"$logs"; then
    ready="1"
    break
  fi
  sleep 2
done

if [[ "$ready" != "1" ]]; then
  echo "等待恢复超时（${timeout_seconds}s），日志尾部：" >&2
  docker logs "$container" 2>&1 | tail -n 40 >&2 || true
  echo "现场已保留：容器 $container，数据卷 $volume" >&2
  exit 1
fi

in_recovery="$(docker exec "$container" psql -U "$POSTGRES_USER" -d postgres -tAc 'SELECT pg_is_in_recovery()' 2>/dev/null | tr -d '[:space:]' || true)"
echo "恢复完成：pg_is_in_recovery=${in_recovery:-未知}"
# 清掉恢复期写入 postgresql.auto.conf 的设置，避免以后把这个实例切回生产时
# 仍带着 recovery_target_*（没有 recovery.signal 时会被忽略，但不该留隐患）。
for setting in restore_command recovery_target_time recovery_target_name recovery_target_lsn \
  recovery_target_xid recovery_target_action recovery_target_inclusive; do
  docker exec "$container" psql -U "$POSTGRES_USER" -d postgres -tAc \
    "ALTER SYSTEM RESET $setting" >/dev/null 2>&1 || true
done
# promote 之后 pg_last_xact_replay_timestamp() 已不可读，实际停点只能从日志取。
# 注意「recovery stopping before commit ...」是正常输出（停在该事务之前），
# 不代表失败：目标早于基线时也会停在这里；是否达到预期请结合 --check-sql 判断。
grep -E "recovery stopping|redo done|last completed transaction" <<<"$logs" | tail -n 3 || true

if [[ -n "$check_sql" ]]; then
  echo "验证 SQL（库 $check_db）: $check_sql"
  docker exec "$container" psql -U "$POSTGRES_USER" -d "$check_db" -v ON_ERROR_STOP=1 -c "$check_sql"
fi

echo
echo "临时实例仍在运行，核对完成后清理："
echo "  docker exec -it $container psql -U $POSTGRES_USER -d $POSTGRES_DB"
echo "  docker logs -f $container"
echo "  docker rm -f $container && docker volume rm $volume"

if [[ "$cleanup" == "1" ]]; then
  docker rm -f "$container" >/dev/null
  docker volume rm "$volume" >/dev/null
  echo "已按 --cleanup 删除临时实例与数据卷。"
fi
