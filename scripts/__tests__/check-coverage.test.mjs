/**
 * @file 覆盖率门禁单测
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  findCriticalKey,
  isCoverageStale,
  latestSourceMtime,
  staleReasons,
} from "../check-coverage.mjs";

test("源码比覆盖率产物新时判定过期", () => {
  assert.equal(
    isCoverageStale({
      summaryMtime: 100,
      latestSourceMtime: 200,
      now: 200,
      maxAgeMs: 0,
    }),
    true,
  );
});

test("产物超过 maxAge 也判定过期", () => {
  assert.equal(
    isCoverageStale({
      summaryMtime: 100,
      latestSourceMtime: 100,
      now: 1000,
      maxAgeMs: 500,
    }),
    true,
  );
});

test("critical 文件按包名全路径匹配，不串包", () => {
  const summary = {
    "/repo/packages/server-core/src/common/x.ts": {},
    "/repo/apps/admin-api/src/common/x.ts": {},
  };
  assert.equal(
    findCriticalKey(summary, "server-core", "src/common/x.ts"),
    "/repo/packages/server-core/src/common/x.ts",
  );
});

test("产物较新且未超时不算过期", () => {
  assert.equal(
    isCoverageStale({
      summaryMtime: 300,
      latestSourceMtime: 200,
      now: 300,
      maxAgeMs: 1000,
    }),
    false,
  );
});

test("maxAge=0 且源码未更新时不算过期", () => {
  assert.equal(
    isCoverageStale({
      summaryMtime: 100,
      latestSourceMtime: 100,
      now: 99999,
      maxAgeMs: 0,
    }),
    false,
  );
});

test("critical 多条同后缀匹配应报错", () => {
  const summary = {
    "/repo/a/server-core/src/common/x.ts": {},
    "/repo/b/server-core/src/common/x.ts": {},
  };
  assert.throws(
    () => findCriticalKey(summary, "server-core", "src/common/x.ts"),
    /匹配到 2 条/,
  );
});

test("源码目录缺失/为空返回 null，忽略 .d.ts 与 main.ts", () => {
  assert.equal(latestSourceMtime("/definitely/not/exist"), null);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-empty-"));
  const onlyGenerated = fs.mkdtempSync(
    path.join(os.tmpdir(), "coverage-generated-"),
  );
  try {
    assert.equal(latestSourceMtime(empty), null);
    fs.writeFileSync(path.join(onlyGenerated, "a.d.ts"), "");
    fs.writeFileSync(path.join(onlyGenerated, "main.ts"), "");
    assert.equal(latestSourceMtime(onlyGenerated), null);
    fs.writeFileSync(path.join(onlyGenerated, "a.ts"), "export {};");
    assert.equal(typeof latestSourceMtime(onlyGenerated), "number");
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
    fs.rmSync(onlyGenerated, { recursive: true, force: true });
  }
});

test("合并产物新鲜时无过期原因", () => {
  assert.deepEqual(
    staleReasons({
      summaryMtime: 300,
      sourceMtime: 200,
      now: 400,
      maxAgeMs: 1000,
      inputs: [{ label: "单测", path: "a.json", mtime: 250 }],
    }),
    [],
  );
});

test("原始输入早于源码或晚于合并产物均判定过期", () => {
  const staleInput = staleReasons({
    summaryMtime: 300,
    sourceMtime: 200,
    now: 400,
    maxAgeMs: 1000,
    inputs: [{ label: "单测", path: "unit.json", mtime: 150 }],
  });
  assert.match(staleInput.join("\n"), /单测覆盖率产物早于源码修改/);

  const staleMerge = staleReasons({
    summaryMtime: 220,
    sourceMtime: 200,
    now: 400,
    maxAgeMs: 1000,
    inputs: [{ label: "集成", path: "it.json", mtime: 250 }],
  });
  assert.match(staleMerge.join("\n"), /早于集成覆盖率产物/);
});

test("合并产物超过 maxAge 或源码目录缺失也判定过期", () => {
  const expired = staleReasons({
    summaryMtime: 100,
    sourceMtime: 50,
    now: 10000,
    maxAgeMs: 500,
    inputs: [],
  });
  assert.match(expired.join("\n"), /合并覆盖率产物超过/);
  assert.deepEqual(
    staleReasons({
      summaryMtime: 100,
      sourceMtime: null,
      now: 100,
      maxAgeMs: 0,
    }),
    ["源码目录不存在或为空"],
  );
});
