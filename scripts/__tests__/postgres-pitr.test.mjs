/**
 * @file WAL 归档与时间点恢复（PITR）脚本的静态检查
 *
 * 这些脚本要起真实容器，单测里不执行（需要 Docker 与一份可恢复的基线）。
 * 但它们有几条「一改就静默失效」的约定，只能靠本文件兜住：
 *
 *  1. archive_command 必须拒绝覆盖已有 WAL 段，并且只有在真正落盘后才返回 0。
 *     返回 0 却没落盘，PostgreSQL 会回收 WAL，恢复链直接断开。
 *  2. 清理脚本只能以「最早保留的基线」为界，且默认必须先确认。
 *  3. 恢复脚本绝不能碰生产数据卷 postgres_data，且目标值不能注入配置。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const WAL_MOUNT = "/var/lib/postgresql/wal-archive";

/** 读取仓库内文件 */
function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

/** 断言脚本通过 bash/sh 语法检查 */
function assertSyntax(script, shell = "bash") {
  const result = spawnSync(shell, ["-n", path.join(ROOT, script)], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${script}: ${result.stderr}`);
}

test("生产 compose 为 postgres 开启 WAL 归档", () => {
  const compose = read("docker-compose.prod.yml");
  assert.match(compose, /wal_level=replica/);
  assert.match(compose, /archive_mode=on/);
  assert.match(compose, /archive_timeout=60/);
});

test("archive_command 不覆盖已有段，并在落盘后才返回成功", () => {
  const compose = read("docker-compose.prod.yml");
  const command = compose.match(/archive_command=([^"\n]+)/)?.[1] ?? "";

  assert.match(command, new RegExp(`test ! -f ${WAL_MOUNT}/%f`), "必须拒绝覆盖");
  assert.match(command, /cp %p/, "必须复制当前段");
  assert.match(command, /sync /, "cp 之后必须 sync，否则崩溃时会留下半截归档");
  assert.match(command, /umask 077/, "WAL 含业务数据，归档文件必须仅属主可读");
});

test("postgres 挂载 WAL 归档目录与入口包装脚本", () => {
  const compose = read("docker-compose.prod.yml");
  assert.match(
    compose,
    /POSTGRES_WAL_ARCHIVE_DIR:-\.\/backups\/wal-archive\}:\/var\/lib\/postgresql\/wal-archive/,
  );
  assert.match(
    compose,
    /\.\/docker\/postgres-entrypoint\.sh:\/usr\/local\/bin\/postgres-entrypoint\.sh:ro/,
  );
  assert.match(compose, /entrypoint: \["\/usr\/local\/bin\/postgres-entrypoint\.sh"\]/);
});

test("postgres 入口脚本准备归档目录后交回官方入口", () => {
  const source = read("docker/postgres-entrypoint.sh");
  assertSyntax("docker/postgres-entrypoint.sh", "sh");
  assert.match(source, /chmod 700/);
  assert.match(source, /chown postgres:postgres/);
  assert.match(source, /su-exec postgres test -w/, "必须实测可写，不能只 chown");
  assert.match(source, /exec docker-entrypoint\.sh "\$@"/, "必须保留官方入口逻辑");
});

test("基线备份脚本有前置校验、完整校验与 WAL 起点记录", () => {
  const source = read("scripts/db-basebackup.sh");
  assertSyntax("scripts/db-basebackup.sh");

  assert.match(source, /SHOW archive_mode/, "archive_mode 关闭时必须拒绝备份");
  assert.match(source, /pg_basebackup/, "必须使用物理基线备份");
  assert.match(source, /-X stream/, "-X fetch 有 WAL 被回收的窗口");
  assert.match(source, /pg_verifybackup/, "必须做逐文件校验");
  assert.match(source, /START WAL LOCATION/);
  assert.match(source, /start_wal_file=/, "manifest 必须记录起始 WAL 段");
  assert.match(source, /\^\[0-9A-F\]\{24\}\$/, "WAL 段名必须白名单校验");
  assert.match(source, /df -Pk/, "必须有磁盘空间预检");
  assert.match(source, /count - 1/, "保留策略必须永远保留最新一份");
});

test("WAL 清理脚本以最早基线为界，默认需要确认", () => {
  const source = read("scripts/db-wal-prune.sh");
  assertSyntax("scripts/db-wal-prune.sh");

  // 容器内路径必须与 compose 挂载点一致
  assert.match(
    read("docker-compose.prod.yml"),
    /:\/var\/lib\/postgresql\/wal-archive\b/,
    "compose 应把归档目录挂到容器内固定路径",
  );
  assert.match(source, new RegExp(`WAL_ARCHIVE_PATH=.*${WAL_MOUNT}`));
  assert.match(source, /pg_archivecleanup/);
  assert.match(source, /CONFIRM_WAL_PRUNE.*!=.*"yes"/, "默认必须拒绝删除");
  assert.match(source, /DRY_RUN/, "必须支持干跑");
  assert.match(source, /没有可用的基线备份/, "没有基线时不能清理 WAL");
  assert.match(source, /start_wal_file/);
});

test("PITR 恢复脚本不碰生产数据卷，且目标值不可注入", () => {
  const source = read("scripts/db-pitr-restore.sh");
  assertSyntax("scripts/db-pitr-restore.sh");

  assert.doesNotMatch(source, /postgres_data/, "恢复必须使用独立临时卷");
  assert.match(source, /recovery\.signal/);
  assert.match(source, /restore_command = 'cp \/var\/lib\/postgresql\/wal-archive\/%f %p'/);
  assert.match(source, /recovery_target_action = 'promote'/);
  assert.match(source, /reject_unsafe/, "目标值必须拒绝单引号/控制字符");
  assert.match(source, /recovery stopping\|redo done/, "必须回显实际恢复停点");
  assert.match(source, /pg_is_in_recovery/);
  assert.match(source, /-p "127\.0\.0\.1:\$port:5432"/, "临时实例只绑定回环");
  for (const option of ["--time", "--name", "--lsn", "--xid"]) {
    assert.ok(source.includes(option), `缺少恢复目标选项 ${option}`);
  }
});

test("脚本可执行并登记了 pnpm 别名", () => {
  for (const script of [
    "scripts/db-basebackup.sh",
    "scripts/db-wal-prune.sh",
    "scripts/db-pitr-restore.sh",
  ]) {
    const mode = fs.statSync(path.join(ROOT, script)).mode;
    assert.ok(mode & 0o111, `${script} 需要可执行位`);
  }
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["db:basebackup"], "bash scripts/db-basebackup.sh");
  assert.equal(pkg.scripts["db:wal:prune"], "bash scripts/db-wal-prune.sh");
  assert.equal(pkg.scripts["db:pitr:restore"], "bash scripts/db-pitr-restore.sh");
});

test(".env.prod.example 记录 WAL 归档目录", () => {
  const example = read(".env.prod.example");
  assert.match(example, /# POSTGRES_WAL_ARCHIVE_DIR=\.\/backups\/wal-archive/);
});
