/**
 * @file E2E 测试目标守卫的单测
 *
 * 目的：`CI=1` 不能再把开发库 DATABASE_URL 带进 E2E；远程库/Redis db0
 * 必须在任何 DROP SCHEMA/FLUSHDB 之前失败。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertTestDatabaseUrl,
  assertTestRedisUrl,
  DEFAULT_E2E_DATABASE_URL,
  resolveE2eDatabaseUrl,
  resolveE2eRedisUrl,
} from "../../tests/shared/e2e-target.mjs";

test("CI=1 且只有开发 DATABASE_URL 时显式失败", () => {
  assert.throws(
    () =>
      resolveE2eDatabaseUrl({
        CI: "1",
        DATABASE_URL: "postgresql://user:password@localhost:5432/uniplate",
      }),
    /必须显式设置 E2E_DATABASE_URL/,
  );
});

test("非 CI 环境缺省使用 uniplate_e2e", () => {
  assert.equal(resolveE2eDatabaseUrl({}), DEFAULT_E2E_DATABASE_URL);
});

test("E2E_DATABASE_URL 优先于 DATABASE_URL", () => {
  const explicit =
    "postgresql://user:password@localhost:5432/uniplate_e2e";
  assert.equal(
    resolveE2eDatabaseUrl({
      E2E_DATABASE_URL: explicit,
      DATABASE_URL: "postgresql://user:password@localhost:5432/uniplate",
    }),
    explicit,
  );
});

test("允许 e2e/itest/test 前缀库名与分片后缀", () => {
  for (const name of [
    "uniplate_e2e",
    "uniplate_e2e_shard1",
    "itest",
    "test_foo",
  ]) {
    assert.equal(
      assertTestDatabaseUrl(
        `postgresql://user:password@localhost:5432/${name}`,
      ).databaseName,
      name,
    );
  }
});

test("拒绝开发库与 production_test", () => {
  for (const name of ["uniplate", "production_test", "latest"]) {
    assert.throws(
      () =>
        assertTestDatabaseUrl(
          `postgresql://user:password@localhost:5432/${name}`,
        ),
      /拒绝重置非测试数据库/,
    );
  }
});

test("远程数据库需显式放行", () => {
  const url =
    "postgresql://user:password@db.example.com:5432/uniplate_e2e";
  assert.throws(
    () => assertTestDatabaseUrl(url),
    /拒绝重置远程数据库主机/,
  );
  assert.equal(
    assertTestDatabaseUrl(url, { E2E_ALLOW_REMOTE_DB: "1" }).databaseName,
    "uniplate_e2e",
  );
});

test("Redis 默认 db1；db0 与远程需显式放行", () => {
  assert.equal(resolveE2eRedisUrl({}), "redis://localhost:6379/1");
  assert.throws(
    () => assertTestRedisUrl("redis://localhost:6379/0"),
    /拒绝在 Redis db0/,
  );
  assert.equal(
    assertTestRedisUrl("redis://localhost:6379/0", {
      E2E_ALLOW_REDIS_DB0: "1",
    }),
    "redis://localhost:6379/0",
  );
  assert.throws(
    () => assertTestRedisUrl("redis://redis.example.com:6379/1"),
    /拒绝在非本机 Redis/,
  );
  assert.equal(
    assertTestRedisUrl("redis://redis.example.com:6379/1", {
      E2E_ALLOW_REMOTE_REDIS: "1",
    }),
    "redis://redis.example.com:6379/1",
  );
});

test("Prisma ?host= 不能绕过远程守卫", () => {
  assert.throws(
    () =>
      assertTestDatabaseUrl(
        "postgresql://user:password@localhost:5432/uniplate_e2e?host=db.example.com",
      ),
    /拒绝重置远程数据库主机/,
  );
  assert.equal(
    assertTestDatabaseUrl(
      "postgresql://user:password@localhost:5432/uniplate_e2e?host=/var/run/postgresql",
    ).databaseName,
    "uniplate_e2e",
  );
  assert.throws(
    () =>
      assertTestDatabaseUrl(
        "postgresql://user:password@localhost:5432/uniplate_e2e?host=localhost&host=db.example.com",
      ),
    /拒绝重置远程数据库主机/,
  );
  assert.throws(
    () =>
      assertTestDatabaseUrl(
        "postgresql://user:password@localhost:5432/uniplate_e2e?socket=relative.sock",
      ),
    /非法 socket 路径/,
  );
});

test("Redis db 的等价写法不能绕过 db0 守卫", () => {
  for (const db of ["0", "00", "0/", "0.0", "0x0", "-0", "0%20"]) {
    assert.throws(
      () => assertTestRedisUrl(`redis://localhost:6379/${db}`),
      /拒绝在 Redis db0|非法 Redis 逻辑库/,
    );
  }
  assert.equal(
    assertTestRedisUrl("redis://localhost:6379/1"),
    "redis://localhost:6379/1",
  );
});

test("非法 URL 的错误消息不泄露密码", () => {
  assert.throws(
    () =>
      assertTestDatabaseUrl(
        "postgresql://user:s3cr3t@ho st:5432/uniplate_e2e",
      ),
    (error) => !String(error.message).includes("s3cr3t"),
  );
  assert.throws(
    () => assertTestRedisUrl("redis://user:s3cr3t@ho st:6379/1"),
    (error) => !String(error.message).includes("s3cr3t"),
  );
});
