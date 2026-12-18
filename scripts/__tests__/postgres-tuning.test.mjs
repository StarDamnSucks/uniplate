/**
 * @file 生产 PostgreSQL 基础参数检查
 *
 * issue #189：生产 postgres 容器 2g 内存 / 2 CPU，但没有任何参数调优，
 * shared_buffers 仍是默认 128MB，max_connections 也没按连接池容量规划。
 *
 * 参数写在 docker-compose.prod.yml 的 command 里，改动时很容易被删掉或与
 * mem_limit 脱节。这里守住几条约定：
 *  1. 关键参数齐全，且每个只出现一次（重复 -c 会静默以后者为准）；
 *  2. shared_buffers 与容器内存配套（约 25%），不会挤掉连接内存与 page cache；
 *  3. work_mem / autovacuum_work_mem / 连接数的最坏情况预算仍在 cgroup 内；
 *  4. max_connections 覆盖连接容量公式，SSD 相关参数也确实按 SSD 设置。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const COMPOSE = path.join(ROOT, "docker-compose.prod.yml");
const ENV_EXAMPLE = path.join(ROOT, ".env.prod.example");

/** 需要显式调优的参数：缺失或重复都会让基线静默回退 */
const TUNED_SETTINGS = [
  "shared_buffers",
  "effective_cache_size",
  "work_mem",
  "maintenance_work_mem",
  "autovacuum_work_mem",
  "max_connections",
  "random_page_cost",
  "effective_io_concurrency",
  "maintenance_io_concurrency",
];

/** 取出 docker-compose.prod.yml 中 postgres 服务的配置块 */
function postgresServiceBlock() {
  const compose = fs.readFileSync(COMPOSE, "utf8");
  const start = compose.search(/^ {2}postgres:$/m);
  assert.notEqual(start, -1, "compose 中应有 postgres 服务");
  const rest = compose.slice(start + 1);
  const end = rest.search(/^ {2}[a-zA-Z0-9_-]+:$/m);
  return end === -1 ? rest : rest.slice(0, end);
}

/** 读取 command 中唯一的一个 `-c name=value` */
function setting(block, name) {
  const matches = [
    ...block.matchAll(new RegExp(`^\\s*-\\s*${name}=(\\S+)\\s*$`, "gm")),
  ];
  assert.equal(matches.length, 1, `${name} 应恰好配置一次（重复 -c 会静默覆盖）`);
  return matches[0][1];
}

/** 把 512MB / 1GB 解析为 MB */
function sizeMb(value) {
  const match = /^(\d+)(MB|GB)$/.exec(value);
  assert.ok(match, `无法识别的内存大小: ${value}`);
  return Number(match[1]) * (match[2] === "GB" ? 1024 : 1);
}

/** 容器内存上限（MB），只接受本文件推导时使用的 g 单位 */
function memoryLimitMb(block) {
  const match = /^\s*mem_limit:\s*(\d+)g$/m.exec(block);
  assert.ok(match, "postgres 服务应有以 g 为单位的 mem_limit");
  return Number(match[1]) * 1024;
}

/** .env.prod.example 中记录的连接池默认大小 */
function poolLimit() {
  const env = fs.readFileSync(ENV_EXAMPLE, "utf8");
  const match = /^# DB_CONNECTION_LIMIT=(\d+)$/m.exec(env);
  assert.ok(match, ".env.prod.example 应记录 DB_CONNECTION_LIMIT 默认值");
  return Number(match[1]);
}

test("关键参数齐全且各只配置一次", () => {
  const block = postgresServiceBlock();
  for (const name of TUNED_SETTINGS) {
    assert.ok(setting(block, name), `${name} 不应为空`);
  }
});

test("shared_buffers 约为容器内存的 25%，effective_cache_size 不超过一半", () => {
  const block = postgresServiceBlock();
  const limit = memoryLimitMb(block);

  assert.equal(sizeMb(setting(block, "shared_buffers")), limit / 4);
  assert.ok(
    sizeMb(setting(block, "effective_cache_size")) <= limit / 2,
    "effective_cache_size 只是 planner 估计，不应超过 cgroup 的一半",
  );
});

test("查询/维护/连接内存的最坏情况仍在 cgroup 上限内", () => {
  const block = postgresServiceBlock();
  const limit = memoryLimitMb(block);
  const shared = sizeMb(setting(block, "shared_buffers"));
  const work = sizeMb(setting(block, "work_mem"));
  const maintenance = sizeMb(setting(block, "maintenance_work_mem"));
  const autovacuum = sizeMb(setting(block, "autovacuum_work_mem"));
  const maxConnections = Number(setting(block, "max_connections"));
  const pool = poolLimit();

  assert.ok(
    autovacuum <= maintenance,
    "autovacuum_work_mem 不应大于 maintenance_work_mem",
  );

  // 与 runbook 的预算表一致：wal_buffers 16MB、每个连接约 2MB、
  // 其他共享内存/进程开销约 100MB；查询按池连接 × 3 个排序/哈希节点估算。
  const worstCase =
    shared + 16 + work * pool * 3 + autovacuum * 3 + maxConnections * 2 + 100;

  assert.ok(
    worstCase < limit,
    `最坏情况 ${worstCase}MB 必须小于 mem_limit ${limit}MB`,
  );
});

test("max_connections 覆盖多副本连接池 + 迁移/监控/保留", () => {
  const block = postgresServiceBlock();
  const maxConnections = Number(setting(block, "max_connections"));
  const pool = poolLimit();
  const replicas = 4;
  const transient = 10; // 迁移/seed、监控、人工 psql
  const reserved = 3; // superuser_reserved_connections

  assert.ok(
    maxConnections >= replicas * pool + transient + reserved,
    `${replicas} 副本 × ${pool} + ${transient} + ${reserved} 应 ≤ max_connections(${maxConnections})`,
  );
});

test("SSD 参数：random_page_cost 接近顺序读，并发 IO 高于默认值", () => {
  const block = postgresServiceBlock();

  assert.ok(Number(setting(block, "random_page_cost")) <= 1.5);
  assert.ok(Number(setting(block, "effective_io_concurrency")) >= 100);
  assert.ok(Number(setting(block, "maintenance_io_concurrency")) >= 100);
});
