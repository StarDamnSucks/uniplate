/**
 * @file E2E 并行分片的覆盖门禁单测
 *
 * 目的是兜住「空 shard 只告警不失败」这类假绿：分片数为 0 覆盖时
 * 进程仍 exit 0，CI 会误以为该分片跑过了。
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertShardCoverage,
  assertWeightsCoverage,
  assertWriteWeightsAllowed,
  buildShardEnv,
  buildWeights,
  partitionBuckets,
  resolveShardPlan,
} from "../e2e-parallel.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** 全部文件都给显式权重，避免单测去读磁盘上的 spec */
function bucketsOf(files, total) {
  const weights = Object.fromEntries(files.map((file) => [file, 1]));
  return partitionBuckets(files, total, weights);
}

test("仓库 shard-weights.json 与 tests/e2e/*.spec.ts 完全一致", () => {
  const specDir = join(repoRoot, "tests/e2e");
  const specFiles = readdirSync(specDir)
    .filter((name) => name.endsWith(".spec.ts"))
    .sort()
    .map((name) => `tests/e2e/${name}`);
  const weights = JSON.parse(
    readFileSync(join(specDir, "shard-weights.json"), "utf8"),
  );

  assertWeightsCoverage(specFiles, weights);
});

test("分片数不超过文件数时不应判定为覆盖缺口", () => {
  const buckets = bucketsOf(["a.spec.ts", "b.spec.ts"], 2);
  assert.deepEqual(
    buckets.map((bucket) => bucket.files.length),
    [1, 1],
  );
  assert.doesNotThrow(() => assertShardCoverage(buckets));
});

test("分片数大于文件数时应直接失败而不是告警", () => {
  const buckets = bucketsOf(["a.spec.ts"], 3);
  assert.deepEqual(
    buckets.map((bucket) => bucket.files.length),
    [1, 0, 0],
  );
  assert.throws(
    () => assertShardCoverage(buckets),
    /零覆盖.*空 shard|E2E_SHARDS/,
  );
});

test("没有任何 spec 文件时应失败", () => {
  const buckets = bucketsOf([], 2);
  assert.throws(() => assertShardCoverage(buckets), /没有可用的 spec 文件/);
});

test("权重文件缺 spec 时必须失败", () => {
  assert.throws(
    () =>
      assertWeightsCoverage(
        ["tests/e2e/a.spec.ts", "tests/e2e/b.spec.ts"],
        { "a.spec.ts": 1 },
      ),
    /权重文件缺少/,
  );
});

test("权重文件多余的键必须失败", () => {
  assert.throws(
    () =>
      assertWeightsCoverage(["tests/e2e/a.spec.ts"], {
        "a.spec.ts": 1,
        "b.spec.ts": 2,
      }),
    /权重文件包含.*多余键/,
  );
});

test("buildWeights 保留已有权重", () => {
  const weights = buildWeights(
    ["tests/e2e/a.spec.ts"],
    { "a.spec.ts": 7 },
  );
  assert.deepEqual(weights, { "a.spec.ts": 7 });
});

test("权重值必须是正数", () => {
  assert.throws(
    () => assertWeightsCoverage(["tests/e2e/a.spec.ts"], { "a.spec.ts": "1" }),
    /必须是正数/,
  );
  assert.throws(
    () => assertWeightsCoverage(["tests/e2e/a.spec.ts"], { "a.spec.ts": 0 }),
    /必须是正数/,
  );
  assert.throws(
    () => assertWeightsCoverage(["tests/e2e/a.spec.ts"], null),
    /必须是对象/,
  );
});

test("全量并行模式仍要求权重表完整", () => {
  assert.throws(
    () =>
      resolveShardPlan(
        ["tests/e2e/auth.spec.ts", "tests/e2e/account-privacy.spec.ts"],
        2,
        0,
        { "auth.spec.ts": 12 },
      ),
    /权重文件缺少/,
  );
});

test("单分片模式不依赖完整权重表，缺失键回退到用例数", () => {
  const plan = resolveShardPlan(
    ["tests/e2e/auth.spec.ts", "tests/e2e/account-privacy.spec.ts"],
    2,
    2,
    { "auth.spec.ts": 1_000_000, "stale.spec.ts": 99 },
  );

  assert.deepEqual(
    plan.buckets.map((bucket) => bucket.files.length),
    [1, 1],
  );
  assert.equal(plan.selected?.index, 2);
  assert.deepEqual(plan.selected?.files, [
    "tests/e2e/account-privacy.spec.ts",
  ]);
});

test("单分片模式索引越界时失败", () => {
  assert.throws(
    () =>
      resolveShardPlan(
        ["tests/e2e/auth.spec.ts"],
        2,
        3,
        { "auth.spec.ts": 12 },
      ),
    /超出范围/,
  );
});

test("CI 下禁止写权重文件", () => {
  assert.throws(() => assertWriteWeightsAllowed({ CI: "1" }), /不允许/);
  assert.doesNotThrow(() => assertWriteWeightsAllowed({}));
});

test("分片子进程带上独立端口/连接串并绕过 Vite command lock", () => {
  const env = buildShardEnv({ BASE_MARKER: "keep" }, 2, 4, {
    apiPort: 18090,
    webPort: 18091,
    databaseUrl:
      "postgresql://user:password@localhost:5432/uniplate_e2e_shard2?schema=public",
    redisUrl: "redis://localhost:6379/2",
  });

  assert.equal(env.BASE_MARKER, "keep");
  assert.equal(env.E2E_SHARD_INDEX, "2");
  assert.equal(env.E2E_SHARD_TOTAL, "4");
  assert.equal(env.E2E_API_PORT, "18090");
  assert.equal(env.E2E_WEB_PORT, "18091");
  assert.match(env.E2E_DATABASE_URL, /uniplate_e2e_shard2/);
  assert.equal(env.E2E_REDIS_URL, "redis://localhost:6379/2");
  assert.equal(env.REDIS_URL, "redis://localhost:6379/2");
  assert.equal(env.E2E_VITE_BYPASS_LOCK, "1");
});
