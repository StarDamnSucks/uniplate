/**
 * @file E2E 并行分片的覆盖门禁单测
 *
 * 目的是兜住「空 shard 只告警不失败」这类假绿：分片数为 0 覆盖时
 * 进程仍 exit 0，CI 会误以为该分片跑过了。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { assertShardCoverage, partitionBuckets } from "../e2e-parallel.mjs";
import {
  assertWeightsCoverage,
  assertWriteWeightsAllowed,
  buildWeights,
} from "../e2e-parallel.mjs";

/** 全部文件都给显式权重，避免单测去读磁盘上的 spec */
function bucketsOf(files, total) {
  const weights = Object.fromEntries(files.map((file) => [file, 1]));
  return partitionBuckets(files, total, weights);
}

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

test("CI 下禁止写权重文件", () => {
  assert.throws(() => assertWriteWeightsAllowed({ CI: "1" }), /不允许/);
  assert.doesNotThrow(() => assertWriteWeightsAllowed({}));
});
