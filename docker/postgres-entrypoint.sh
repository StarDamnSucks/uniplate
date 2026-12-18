#!/bin/sh
# PostgreSQL 容器入口包装。
#
# WAL 归档目录是宿主目录 bind mount，首次挂载时通常属于 root；而
# archive_command 以 postgres 用户执行，没有写权限时会持续失败，pg_wal
# 无法回收，最终写满磁盘并让数据库停止服务。这里在官方入口之前准备好目录，
# 再把控制权交回 docker-entrypoint.sh（initdb、降权、信号处理都由它负责）。
set -eu

archive_dir="${WAL_ARCHIVE_DIR:-/var/lib/postgresql/wal-archive}"

# 归档目录只应是独立的专用目录：拒绝符号链接，避免 chown/chmod 跟随到宿主其它路径
if [ -L "$archive_dir" ]; then
  echo "WAL 归档目录不能是符号链接: $archive_dir" >&2
  exit 1
fi

mkdir -p "$archive_dir"
# 某些文件系统（如 macOS 的 bind mount）不支持 chown，但不能因此拒绝启动：
# 下面以 postgres 身份实测可写性，真正不可用时才失败。
if ! chown postgres:postgres "$archive_dir" 2>/dev/null; then
  echo "警告：无法修改 WAL 归档目录属主，继续检查可写性: $archive_dir" >&2
fi
chmod 700 "$archive_dir" 2>/dev/null || true

# 宁可启动失败，也不要让归档静默停止：archive_command 失败只会写日志，
# 长时间无人发现就是磁盘写满、数据库宕机。
if ! su-exec postgres test -w "$archive_dir"; then
  echo "WAL 归档目录对 postgres 用户不可写: $archive_dir" >&2
  echo "请检查宿主目录权限（容器内 postgres 为 uid 999）" >&2
  exit 1
fi

exec docker-entrypoint.sh "$@"
