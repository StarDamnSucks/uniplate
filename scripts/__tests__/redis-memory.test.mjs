/**
 * @file Redis 内存上限配置检查
 *
 * issue #21：生产 Redis 没有 maxmemory 与淘汰策略，容器却受 512m cgroup
 * 限制，内存涨满时会被内核 OOM-kill，锁、Token 黑名单和缓存一起丢失。
 *
 * 这里守住三条容易静默回退的约定：
 *  1. 入口脚本必须真的写入 maxmemory / maxmemory-policy（默认 noeviction）；
 *  2. 默认上限必须明显低于容器 mem_limit，否则仍会先撞 cgroup；
 *  3. 配置值来自环境变量、会原样写进配置文件，非法值必须拒绝启动，
 *     不能让换行注入额外配置项。
 *
 * 入口脚本用假的 redis-server / su-exec 实际执行一遍，而不是只做文本匹配。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const ENTRYPOINT = path.join(ROOT, "docker", "redis-entrypoint.sh");
const COMPOSE = path.join(ROOT, "docker-compose.prod.yml");
const ENV_EXAMPLE = path.join(ROOT, ".env.prod.example");
const REDIS_CONF = "/tmp/redis.conf";

/**
 * 在无 Redis 的环境里执行入口脚本，返回它交给 redis-server 的配置内容。
 *
 * 入口脚本最后 `exec redis-server "$conf"`：把 redis-server 换成只打印配置的
 * 假命令，再放一个假 su-exec（忽略用户参数直接执行命令），即可走完真实分支。
 *
 * @param {Record<string, string>} env - 覆盖的环境变量
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
function runEntrypoint(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redis-entrypoint-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);

  const fakeRedis = path.join(bin, "redis-server");
  fs.writeFileSync(fakeRedis, '#!/bin/sh\ncat "$1"\n');
  fs.chmodSync(fakeRedis, 0o755);

  const fakeSuExec = path.join(bin, "su-exec");
  fs.writeFileSync(fakeSuExec, '#!/bin/sh\nshift\nexec "$@"\n');
  fs.chmodSync(fakeSuExec, 0o755);

  try {
    const result = spawnSync("sh", [ENTRYPOINT], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        REDIS_PASSWORD: "test-redis-password",
        ...env,
      },
    });
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(REDIS_CONF, { force: true });
  }
}

/** 取出 docker-compose.prod.yml 里 redis 服务的配置块 */
function redisServiceBlock() {
  const compose = fs.readFileSync(COMPOSE, "utf8");
  const start = compose.search(/^ {2}redis:$/m);
  assert.notEqual(start, -1, "compose 中应有 redis 服务");
  const rest = compose.slice(start + 1);
  const end = rest.search(/^ {2}[a-zA-Z0-9_-]+:$/m);
  return end === -1 ? rest : rest.slice(0, end);
}

test("入口脚本默认写入 maxmemory 256mb 且不淘汰", () => {
  const { status, stdout, stderr } = runEntrypoint();
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^appendonly yes$/m);
  assert.match(stdout, /^maxmemory 256mb$/m);
  assert.match(stdout, /^maxmemory-policy noeviction$/m);
});

test("maxmemory 与策略可通过环境变量覆盖，非 noeviction 时告警", () => {
  const { status, stdout, stderr } = runEntrypoint({
    REDIS_MAXMEMORY: "128mb",
    REDIS_MAXMEMORY_POLICY: "volatile-lru",
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^maxmemory 128mb$/m);
  assert.match(stdout, /^maxmemory-policy volatile-lru$/m);
  assert.match(stderr, /可能淘汰分布式锁或 Token 黑名单/);
});

test("非法淘汰策略拒绝启动，不会把值写进配置", () => {
  const { status, stdout, stderr } = runEntrypoint({
    REDIS_MAXMEMORY_POLICY: "allkeys-nope",
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /REDIS_MAXMEMORY_POLICY 非法/);
  assert.equal(stdout, "");
});

test("maxmemory 中的换行注入被拒绝", () => {
  const { status, stderr } = runEntrypoint({
    REDIS_MAXMEMORY: "256mb\nsave 1 1",
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /REDIS_MAXMEMORY 不能为空或包含空白字符/);
});

test("密码含空白仍然拒绝启动（既有约定）", () => {
  const { status, stderr } = runEntrypoint({ REDIS_PASSWORD: "bad pass" });
  assert.notEqual(status, 0);
  assert.match(stderr, /REDIS_PASSWORD 不能包含空白字符/);
});

test("compose 把内存配置传给容器，且默认上限低于 mem_limit", () => {
  const service = redisServiceBlock();
  assert.match(service, /mem_limit: 512m/);

  const maxmemory = service.match(
    /REDIS_MAXMEMORY: \$\{REDIS_MAXMEMORY:-(\d+)mb\}/,
  );
  assert.ok(maxmemory, "compose 应传递 REDIS_MAXMEMORY 默认值");
  assert.ok(
    Number(maxmemory[1]) < 512,
    `默认 maxmemory ${maxmemory[1]}m 必须低于容器 512m，否则先撞 cgroup`,
  );
  assert.match(
    service,
    /REDIS_MAXMEMORY_POLICY: \$\{REDIS_MAXMEMORY_POLICY:-noeviction\}/,
  );
});

test(".env.prod.example 记录了两个新变量", () => {
  const example = fs.readFileSync(ENV_EXAMPLE, "utf8");
  assert.match(example, /^# REDIS_MAXMEMORY=256mb$/m);
  assert.match(example, /^# REDIS_MAXMEMORY_POLICY=noeviction$/m);
});

test("入口脚本通过 sh 语法检查", () => {
  const result = spawnSync("sh", ["-n", ENTRYPOINT], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
