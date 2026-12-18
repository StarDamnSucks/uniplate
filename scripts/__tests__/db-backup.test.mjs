/**
 * @file 备份/恢复脚本的静态检查与纯函数级测试
 *
 * 真正跑备份需要 Docker + PostgreSQL（见 docker/backup/README.md），单测里只覆盖
 * 不需要数据库、但一改就会静默失效的约定：
 *
 *  1. 所有脚本通过 `bash -n`，且可执行；
 *  2. 备份状态文件/新鲜度检查的正确行为（新鲜、过期、缺失、旧 ISO 格式）；
 *  3. Webhook 内容做 JSON 转义，失败告警不会因为引号/换行变成坏 JSON；
 *  4. textfile 指标在失败时保留上一次成功时间；
 *  5. systemd/cron 调度资产存在且指向统一入口。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = path.resolve(SCRIPTS_DIR, "..");
const LIB = path.join(SCRIPTS_DIR, "lib", "backup.sh");
const CHECK = path.join(SCRIPTS_DIR, "db-backup-check.sh");
const BACKUP = path.join(SCRIPTS_DIR, "db-backup.sh");
const BACKUP_CRON = path.join(SCRIPTS_DIR, "db-backup-cron.sh");
const RESTORE = path.join(SCRIPTS_DIR, "db-restore.sh");
const DRILL = path.join(SCRIPTS_DIR, "db-restore-drill.sh");
const SHELL_SCRIPTS = [LIB, CHECK, BACKUP, BACKUP_CRON, RESTORE, DRILL];

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uniplate-backup-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCheck(stateFile, extraEnv = {}) {
  return spawnSync("bash", [CHECK], {
    encoding: "utf8",
    env: {
      ...process.env,
      BACKUP_STATE_FILE: stateFile,
      ...extraEnv,
    },
  });
}

function writeState(file, epoch, iso, artifact = "/tmp/db.dump.age") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${epoch}\t${iso}\t${artifact}\n`);
}

test("所有 shell 脚本语法检查通过", () => {
  for (const script of SHELL_SCRIPTS) {
    const result = spawnSync("bash", ["-n", script], { encoding: "utf8" });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});

test("脚本可执行并登记了 pnpm 别名", () => {
  for (const script of [CHECK, BACKUP, BACKUP_CRON, RESTORE, DRILL]) {
    assert.ok(fs.statSync(script).mode & 0o111, `${script} 需要可执行位`);
  }
  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  );
  assert.equal(pkg.scripts["db:backup"], "bash scripts/db-backup.sh");
  assert.equal(pkg.scripts["db:backup:cron"], "bash scripts/db-backup-cron.sh");
  assert.equal(pkg.scripts["db:backup:check"], "bash scripts/db-backup-check.sh");
  assert.equal(pkg.scripts["db:restore:drill"], "bash scripts/db-restore-drill.sh");
});

test("db-backup.sh 保持权限收紧与失败告警出口", () => {
  const source = fs.readFileSync(BACKUP, "utf8");
  assert.match(source, /^umask 077$/m);
  assert.match(source, /chmod 700 "\$BACKUP_DIR"/);
  assert.match(source, /chmod 600 "\$tmp"/);
  assert.match(source, /source "\$SCRIPT_DIR\/lib\/backup\.sh"/);
  assert.match(source, /^trap backup_exit EXIT$/m);
  assert.match(source, /backup_record_success/);
  assert.match(source, /backup_notify_failure/);
  // 异地保存必须先加密
  assert.match(source, /BACKUP_ALLOW_UNENCRYPTED_REMOTE/);
  assert.match(source, /rclone copyto --checksum/);
});

test("新鲜状态文件通过检查", (t) => {
  const dir = tempDir(t);
  const now = Math.floor(Date.now() / 1000);
  const state = path.join(dir, ".last-success");
  writeState(state, now, new Date(now * 1000).toISOString());
  const result = runCheck(state);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /备份状态正常/);
});

test("过期状态文件返回非零并说明阈值", (t) => {
  const dir = tempDir(t);
  const old = Math.floor(Date.now() / 1000) - 31 * 3600;
  const state = path.join(dir, ".last-success");
  writeState(state, old, new Date(old * 1000).toISOString());
  const result = runCheck(state, { BACKUP_MAX_AGE_HOURS: "30" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /超过阈值 30h/);
});

test("缺失状态文件返回非零", (t) => {
  const dir = tempDir(t);
  const result = runCheck(path.join(dir, "missing"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /未找到有效的最近成功时间/);
});

test("兼容只有 ISO 时间的旧状态格式", (t) => {
  const dir = tempDir(t);
  const now = Math.floor(Date.now() / 1000);
  const iso = new Date(now * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const state = path.join(dir, ".last-success");
  fs.writeFileSync(state, `${iso}\n`);
  const result = runCheck(state);
  assert.equal(result.status, 0, result.stderr);
});

test("失败时指标保留上一次成功时间", (t) => {
  const dir = tempDir(t);
  const now = Math.floor(Date.now() / 1000);
  const state = path.join(dir, ".last-success");
  const metrics = path.join(dir, "backup.prom");
  writeState(state, now - 3600, new Date((now - 3600) * 1000).toISOString());

  const result = spawnSync(
    "bash",
    ["-c", `source "${LIB}"; backup_write_metrics 0 12`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        BACKUP_STATE_FILE: state,
        BACKUP_METRICS_FILE: metrics,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const text = fs.readFileSync(metrics, "utf8");
  assert.match(text, /uniplate_db_backup_last_attempt_success 0/);
  assert.match(text, /uniplate_db_backup_duration_seconds 12/);
  assert.match(
    text,
    new RegExp(`uniplate_db_backup_last_success_timestamp_seconds ${now - 3600}`),
  );
  assert.equal(fs.readdirSync(dir).some((name) => name.includes(".tmp.")), false);
});

test("Webhook 内容做 JSON 转义", (t) => {
  const dir = tempDir(t);
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "curl.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "curl"),
    "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" > \"$CURL_LOG\"\n",
  );
  fs.chmodSync(path.join(bin, "curl"), 0o755);

  const result = spawnSync(
    "bash",
    [
      "-c",
      `source "${LIB}"; backup_send_webhook failure $'boom "quoted"\\nline'`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CURL_LOG: log,
        BACKUP_WEBHOOK_URL: "http://example.invalid/hook",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const logged = fs.readFileSync(log, "utf8");
  assert.match(logged, /数据库备份失败: boom \\"quoted\\"\\nline/);
  assert.doesNotMatch(logged, /boom "quoted"\nline/);
});

test("systemd/cron 调度资产指向统一入口", () => {
  const deploy = path.join(REPO_ROOT, "docker", "backup");
  const timer = fs.readFileSync(path.join(deploy, "uniplate-db-backup.timer"), "utf8");
  assert.match(timer, /^OnCalendar=\*-\*-\* 03:30:00$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^Unit=uniplate-db-backup\.service$/m);

  const service = fs.readFileSync(
    path.join(deploy, "uniplate-db-backup.service"),
    "utf8",
  );
  assert.match(service, /db-backup-cron\.sh/);

  const cron = fs.readFileSync(path.join(deploy, "uniplate-db-backup.cron"), "utf8");
  assert.match(cron, /db-backup-cron\.sh/);

  const env = fs.readFileSync(path.join(deploy, "backup.env.example"), "utf8");
  for (const key of [
    "BACKUP_DIR=",
    "BACKUP_RETENTION_DAYS=",
    "BACKUP_ENCRYPTION_RECIPIENT=",
    "BACKUP_UPLOAD_REMOTE=",
    "BACKUP_WEBHOOK_URL=",
    "BACKUP_HEARTBEAT_URL=",
    "BACKUP_METRICS_FILE=",
    "BACKUP_MAX_AGE_HOURS=",
  ]) {
    assert.ok(env.includes(key), `backup.env.example 缺少 ${key}`);
  }
});
