#!/usr/bin/env bash
# 备份脚本共享函数：状态文件、告警、心跳、Prometheus textfile 指标与进程锁。
# 该文件只被 source，不单独执行；保持 bash 3.2（macOS 自带 bash）兼容。

# 最近一次成功备份的状态文件：BACKUP_STATE_FILE > $BACKUP_DIR/.last-success
backup_state_file() {
  printf '%s\n' "${BACKUP_STATE_FILE:-${BACKUP_DIR:-backups}/.last-success}"
}

backup_now_epoch() {
  date +%s
}

backup_now_iso() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

# 把 ISO-8601 时间解析成 epoch，兼容 GNU date（Linux）与 BSD date（macOS）
backup_parse_iso_epoch() {
  local iso="$1"
  [[ -n "$iso" ]] || return 1
  if date -u -d "$iso" +%s >/dev/null 2>&1; then
    date -u -d "$iso" +%s
    return 0
  fi
  if date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "$iso" +%s >/dev/null 2>&1; then
    date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "$iso" +%s
    return 0
  fi
  if date -j -f "%Y-%m-%dT%H:%M:%S" "$iso" +%s >/dev/null 2>&1; then
    date -j -f "%Y-%m-%dT%H:%M:%S" "$iso" +%s
    return 0
  fi
  return 1
}

# 输出最近一次成功备份的 epoch；没有状态文件或内容非法时返回 1。
# 状态文件首行格式：<epoch>\t<ISO-8601>\t<产物>；也兼容只有 ISO 时间的旧格式。
backup_last_success_epoch() {
  local file first
  file="$(backup_state_file)"
  [[ -r "$file" ]] || return 1
  first="$(awk 'NR == 1 {print $1; exit}' "$file")"
  [[ -n "$first" ]] || return 1
  if [[ "$first" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$first"
    return 0
  fi
  backup_parse_iso_epoch "$first"
}

# 原子写入成功状态：先写临时文件再 rename，监控不会读到半行。
backup_record_success() {
  local artifact="$1"
  local file dir tmp epoch iso
  epoch="$(backup_now_epoch)"
  iso="$(backup_now_iso)"
  file="$(backup_state_file)"
  dir="$(dirname "$file")"
  # 只在目录是本函数新建时收紧权限：调用方可能把它指向 node_exporter
  # textfile 之类的共享目录，chmod 700 会让其他进程读不到。
  if [[ ! -d "$dir" ]]; then
    mkdir -p "$dir"
    chmod 700 "$dir" 2>/dev/null || true
  fi
  tmp="$file.tmp.$$"
  printf '%s\t%s\t%s\n' "$epoch" "$iso" "$artifact" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

# JSON 字符串转义：告警内容可能包含引号、换行和反斜杠。
backup_json_escape() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//$'\n'/\\n}"
  value="${value//$'\r'/\\r}"
  value="${value//$'\t'/\\t}"
  printf '%s' "$value"
}

# 发送 Webhook 告警（Slack 兼容的 {"text": ...}）。
# 告警失败只告警到 stderr，不能掩盖真正的备份失败。
backup_send_webhook() {
  local status="$1" message="$2" url="${BACKUP_WEBHOOK_URL:-}" label payload
  [[ -n "$url" ]] || return 0
  if ! command -v curl >/dev/null 2>&1; then
    echo "警告：未找到 curl，跳过备份告警" >&2
    return 0
  fi
  if [[ "$status" == "success" ]]; then
    label="成功"
  else
    label="失败"
  fi
  payload="{\"text\":\"$(backup_json_escape "[Uniplate] 数据库备份${label}: ${message}")\"}"
  curl -fsS -m 10 --retry 2 -H 'Content-Type: application/json' \
    -d "$payload" "$url" >/dev/null \
    || echo "警告：备份告警发送失败（$url）" >&2
  return 0
}

# 心跳/死信开关：成功 GET 心跳地址，失败按 healthchecks.io 约定 GET <url>/fail。
# 备份进程被 SIGKILL 时不会上报，由心跳服务在超时后告警。
backup_send_heartbeat() {
  local status="$1" url="${BACKUP_HEARTBEAT_URL:-}"
  [[ -n "$url" ]] || return 0
  if ! command -v curl >/dev/null 2>&1; then
    echo "警告：未找到 curl，跳过备份心跳" >&2
    return 0
  fi
  if [[ "$status" == "failure" ]]; then
    url="${url%/}/fail"
  fi
  curl -fsS -m 10 "$url" >/dev/null \
    || echo "警告：备份心跳上报失败（$url）" >&2
  return 0
}

# 失败必须同时触发 Webhook 与心跳；成功默认只打心跳，避免每天一条噪音。
backup_notify_failure() {
  local message="$1"
  backup_send_webhook failure "$message"
  backup_send_heartbeat failure
}

backup_notify_success() {
  local message="$1"
  backup_send_heartbeat success
  if [[ "${BACKUP_ALERT_ON_SUCCESS:-false}" == "true" ]]; then
    backup_send_webhook success "$message"
  fi
}

# 写入 node_exporter textfile collector 指标。失败时保留上一次成功时间，
# 监控可以用 time() - uniplate_db_backup_last_success_timestamp_seconds 告警。
backup_write_metrics() {
  local success="$1" duration="$2" file dir tmp now last
  file="${BACKUP_METRICS_FILE:-}"
  [[ -n "$file" ]] || return 0
  dir="$(dirname "$file")"
  mkdir -p "$dir"
  now="$(backup_now_epoch)"
  last="$(backup_last_success_epoch 2>/dev/null || true)"
  tmp="$file.tmp.$$"
  {
    echo "# HELP uniplate_db_backup_last_attempt_timestamp_seconds 最近一次备份尝试的 Unix 时间戳"
    echo "# TYPE uniplate_db_backup_last_attempt_timestamp_seconds gauge"
    echo "uniplate_db_backup_last_attempt_timestamp_seconds $now"
    echo "# HELP uniplate_db_backup_last_attempt_success 最近一次备份是否成功（1=成功 0=失败）"
    echo "# TYPE uniplate_db_backup_last_attempt_success gauge"
    echo "uniplate_db_backup_last_attempt_success $success"
    echo "# HELP uniplate_db_backup_duration_seconds 最近一次备份耗时（秒）"
    echo "# TYPE uniplate_db_backup_duration_seconds gauge"
    echo "uniplate_db_backup_duration_seconds ${duration:-0}"
    if [[ -n "$last" ]]; then
      echo "# HELP uniplate_db_backup_last_success_timestamp_seconds 最近一次成功备份的 Unix 时间戳"
      echo "# TYPE uniplate_db_backup_last_success_timestamp_seconds gauge"
      echo "uniplate_db_backup_last_success_timestamp_seconds $last"
    fi
  } > "$tmp"
  chmod 644 "$tmp" 2>/dev/null || true
  mv "$tmp" "$file"
}

# 进程锁：Linux 用 flock（进程退出自动释放），macOS 无 flock 时退化为 mkdir +
# PID 存活检查。获取失败返回 1，调用方应直接跳过本次而不是报失败。
backup_acquire_lock() {
  local lock="${BACKUP_LOCK_FILE:-/tmp/uniplate-db-backup.lock}" dir pid
  BACKUP_LOCK_KIND=""
  BACKUP_LOCK_DIR=""
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$lock"
    if ! flock -n 9; then
      echo "已有备份任务在运行（锁: $lock），本次跳过" >&2
      return 1
    fi
    BACKUP_LOCK_KIND="flock"
    return 0
  fi

  dir="${lock}.d"
  if ! mkdir "$dir" 2>/dev/null; then
    pid="$(cat "$dir/pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      echo "已有备份任务在运行（PID $pid，锁: $dir），本次跳过" >&2
      return 1
    fi
    echo "清理陈旧备份锁: $dir" >&2
    # 只删除符合约定的锁目录，避免环境变量指错路径时 rm -rf 到别处
    if [[ "$dir" != *.d ]]; then
      echo "拒绝清理意外锁路径: $dir" >&2
      return 1
    fi
    rm -rf "$dir"
    mkdir "$dir" || return 1
  fi
  printf '%s\n' "$$" > "$dir/pid"
  chmod 700 "$dir" 2>/dev/null || true
  BACKUP_LOCK_KIND="mkdir"
  BACKUP_LOCK_DIR="$dir"
  return 0
}

backup_release_lock() {
  if [[ "${BACKUP_LOCK_KIND:-}" == "mkdir" && "${BACKUP_LOCK_DIR:-}" == *.d ]]; then
    rm -rf "$BACKUP_LOCK_DIR"
  fi
  BACKUP_LOCK_KIND=""
  BACKUP_LOCK_DIR=""
}
