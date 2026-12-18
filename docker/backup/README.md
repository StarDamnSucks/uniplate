# 数据库备份：自动调度、加密、异地保存与监控

对应 issue #182。这里只放**生产运维资产**；脚本本身在 `scripts/`。

## 1. 生产安装（systemd timer，推荐）

```bash
# 备份机需要: docker compose、age、rclone、curl、flock(util-linux)
sudo install -m 600 -o root -g root docker/backup/backup.env.example /etc/uniplate/backup.env
sudo editor /etc/uniplate/backup.env          # 填 age 公钥、rclone 远端、告警地址

sudo install -m 644 docker/backup/uniplate-db-backup.service /etc/systemd/system/
sudo install -m 644 docker/backup/uniplate-db-backup.timer   /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now uniplate-db-backup.timer

# 先手动跑一次并检查产物
sudo systemctl start uniplate-db-backup.service
systemctl status uniplate-db-backup.service
journalctl -u uniplate-db-backup.service -n 100 --no-pager
```

用 cron 代替 systemd 时，把 `uniplate-db-backup.cron` 安装到 `/etc/cron.d/uniplate-db-backup`，并**停用 timer**，不要两套同时启用。

`backup.env` 必须是 `600 root:root`。脚本会强制备份目录 `700`、备份文件 `600`。

## 2. 每天发生了什么

`db-backup-cron.sh` 加载 `/etc/uniplate/backup.env`、补全 `PATH`、加进程锁，然后执行 `db-backup.sh`：

1. 磁盘空间预检，`pg_dump -Fc` 到临时文件。
2. 用容器内 `pg_restore -f /dev/null` 完整读取校验。
3. 用 `age` 加密为 `*.dump.age`，删除本地明文。
4. `rclone copyto --checksum` 上传异地对象存储。
5. 本地/远端按保留期清理（默认 30 天）。
6. 原子写入最近成功时间，发送心跳；失败时发 Webhook + 心跳失败信号。

关键文件：

| 内容 | 默认位置 |
| --- | --- |
| 备份产物 | `/var/backups/uniplate/<db>-<ts>.dump.age` |
| 最近成功时间 | `$BACKUP_DIR/.last-success`（首行 `epoch<TAB>ISO<TAB>产物`） |
| Prometheus 指标 | `$BACKUP_METRICS_FILE`（node_exporter textfile collector） |
| 进程锁 | `/run/uniplate-db-backup.lock` |

## 3. 监控与告警

至少接一种：

- **心跳（推荐）**：`BACKUP_HEARTBEAT_URL` 填 healthchecks.io 一类的 ping URL，周期设为「每天 + 宽限」。成功打点，失败打 `/fail`；进程被 `SIGKILL` 时也会因超时告警。
- **Webhook**：`BACKUP_WEBHOOK_URL` 接 Slack 兼容的 `{"text": ...}`；默认只在失败时发送，`BACKUP_ALERT_ON_SUCCESS=true` 可改为每天都发。
- **Prometheus**：node_exporter 开启 `--collector.textfile.directory`，指标文件由备份写入。

告警规则示例：

```yaml
- alert: UniplateDbBackupStale
  expr: time() - uniplate_db_backup_last_success_timestamp_seconds > 30 * 3600
  for: 10m
  labels: { severity: critical }
  annotations:
    summary: Uniplate 数据库超过 30 小时没有成功备份

- alert: UniplateDbBackupFailed
  expr: uniplate_db_backup_last_attempt_success == 0
  for: 5m
  labels: { severity: critical }
  annotations:
    summary: Uniplate 最近一次数据库备份失败
```

也可以直接跑新鲜度检查（cron/巡检/上线检查）：

```bash
BACKUP_STATE_FILE=/var/backups/uniplate/.last-success pnpm db:backup:check
```

## 4. 恢复

先把密文从异地取回：

```bash
rclone copy s3-backup:uniplate/db/uniplate-20261218-033000.dump.age ./backups/
```

`db-restore.sh` 会自动识别 `.age` 并解密到 600 临时文件：

```bash
# 私钥不要放在备份机上；在恢复机上提供
export BACKUP_AGE_IDENTITY_FILE=/root/.config/age/uniplate-backup.key
CONFIRM_RESTORE=yes RESTORE_CONFIRM_DB=uniplate pnpm db:restore backups/uniplate-20261218-033000.dump.age
```

恢复前停 API；脚本会校验 dump、恢复到临时库、再切换，失败时回滚原库。

**不碰业务库的恢复演练**（建议每周跑一次）：

```bash
export BACKUP_AGE_IDENTITY_FILE=/root/.config/age/uniplate-backup.key
pnpm db:restore:drill backups/uniplate-20261218-033000.dump.age
# 额外校验，例如确认某条测试数据存在：
DRILL_VERIFY_SQL="SELECT id FROM sys_user WHERE username='admin'" \
  pnpm db:restore:drill backups/uniplate-20261218-033000.dump.age
```

演练会创建 `uniplate_drill_*` 一次性库，校验表数量和 `sys_user` 可查后删除；`DRILL_KEEP=1` 可保留现场。

## 5. 验收清单（issue #182）

- [ ] `systemctl list-timers uniplate-db-backup.timer` 显示下一次执行；连续 7 天 `ls /var/backups/uniplate/*.dump.age` 有新增。
- [ ] `.last-success` 每天更新，Prometheus/心跳能看到「最后一次成功时间」。
- [ ] 人为删除一条测试数据后，用 `db:restore:drill` + `DRILL_VERIFY_SQL` 能查到它（或在演练库手工确认）。
- [ ] `stat -c '%a %n' /var/backups/uniplate /var/backups/uniplate/*` 为目录 `700`、文件 `600`。
- [ ] 故意让备份失败（例如临时改错 rclone 远端），确认 Webhook/心跳收到失败告警。
- [ ] 异地存储里存在对应密文，且本机丢失备份后仍能从异地恢复。
