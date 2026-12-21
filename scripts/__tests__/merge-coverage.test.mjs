/**
 * @file 覆盖率合并脚本单测
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  mergeCoverage,
  mergeCoverageMaps,
  mergeFileCoverage,
  percent,
  summarizeCoverage,
} from "../merge-coverage.mjs";

function loc(line, column = 0) {
  return {
    start: { line, column },
    end: { line, column: column + 1 },
  };
}

function fileCoverage(file, hits = {}) {
  return {
    path: file,
    statementMap: { 0: loc(1), 1: loc(2) },
    fnMap: {
      0: { name: "f", decl: loc(1), loc: loc(1), line: 1 },
    },
    branchMap: {
      0: {
        loc: loc(2),
        type: "if",
        locations: [loc(2, 0), loc(2, 10)],
        line: 2,
      },
    },
    s: { 0: hits.s0 ?? 0, 1: hits.s1 ?? 0 },
    f: { 0: hits.f0 ?? 0 },
    b: { 0: hits.b0 ?? [0, 0] },
  };
}

test("同一文件合并命中数：单测与集成互不覆盖", () => {
  const file = "/repo/packages/system-core/src/a.ts";
  const merged = mergeFileCoverage(
    fileCoverage(file, { s0: 1, s1: 0, f0: 1, b0: [1, 0] }),
    fileCoverage(file, { s0: 0, s1: 2, f0: 0, b0: [0, 1] }),
  );

  assert.deepEqual(merged.s, { 0: 1, 1: 2 });
  assert.deepEqual(merged.f, { 0: 1 });
  assert.deepEqual(merged.b, { 0: [1, 1] });
});

test("按包筛选源码并纳入仅集成运行命中的文件", () => {
  const root = "/repo";
  const sourceDir = path.join(root, "packages/system-core/src");
  const fileA = path.join(sourceDir, "a.ts");
  const fileB = path.join(sourceDir, "b.ts");
  const outside = path.join(root, "apps/admin-api/src/other.ts");

  const unitRaw = {
    [fileA]: fileCoverage(fileA, { s0: 1, s1: 0, f0: 0, b0: [0, 0] }),
    [outside]: fileCoverage(outside, { s0: 9, s1: 9, f0: 9, b0: [9, 9] }),
  };
  const integrationRaw = {
    [fileA]: fileCoverage(fileA, { s0: 0, s1: 1, f0: 1, b0: [1, 0] }),
    [fileB]: fileCoverage(fileB, { s0: 1, s1: 1, f0: 1, b0: [1, 1] }),
    [outside]: fileCoverage(outside, { s0: 1, s1: 1, f0: 1, b0: [1, 1] }),
  };

  const { merged, integrationFileCount } = mergeCoverageMaps(
    unitRaw,
    integrationRaw,
    { sourceDir, root },
  );

  assert.equal(integrationFileCount, 2);
  assert.deepEqual(Object.keys(merged).sort(), [fileA, fileB].sort());
  assert.deepEqual(merged[fileA].s, { 0: 1, 1: 1 });
  assert.deepEqual(merged[fileA].f, { 0: 1 });
  assert.deepEqual(merged[fileA].b, { 0: [1, 0] });
  assert.equal(merged[fileB].s[0], 1);

  const summary = summarizeCoverage(merged);
  assert.equal(summary.total.statements.total, 4);
  assert.equal(summary.total.statements.covered, 4);
  assert.equal(summary.total.lines.pct, 100);
  assert.equal(summary.total.functions.pct, 100);
});

test("未覆盖分支与行按 Istanbul 口径汇总", () => {
  const file = "/repo/packages/server-core/src/c.ts";
  const summary = summarizeCoverage({
    [file]: fileCoverage(file, { s0: 1, s1: 0, f0: 0, b0: [1, 0] }),
  });

  assert.equal(summary.total.lines.total, 2);
  assert.equal(summary.total.lines.covered, 1);
  assert.equal(summary.total.lines.pct, 50);
  assert.equal(summary.total.statements.pct, 50);
  assert.equal(summary.total.functions.pct, 0);
  assert.equal(summary.total.branches.pct, 50);
});

test("百分比向下取整且空集合为 100", () => {
  assert.equal(percent(25, 26), 96.15);
  assert.equal(percent(1, 3), 33.33);
  assert.equal(percent(0, 0), 100);
});

test("mergeCoverage 写出各包合并产物并拒绝缺失输入", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-coverage-"));
  try {
    const targets = [
      ["packages/server-core/src", "packages/server-core/coverage"],
      ["packages/system-core/src", "packages/system-core/coverage"],
      ["apps/admin-api/src", "apps/admin-api/coverage"],
    ];
    const integrationRaw = {};
    for (const [sourceDir, coverageDir] of targets) {
      const sourceFile = path.resolve(root, sourceDir, "indexable.ts");
      fs.mkdirSync(path.resolve(root, sourceDir), { recursive: true });
      fs.mkdirSync(path.resolve(root, coverageDir), { recursive: true });
      fs.writeFileSync(
        path.resolve(root, coverageDir, "coverage-final.json"),
        JSON.stringify({
          [sourceFile]: fileCoverage(sourceFile, { s0: 1, b0: [1, 0] }),
        }),
      );
      integrationRaw[sourceFile] = fileCoverage(sourceFile, {
        s1: 1,
        b0: [0, 1],
      });
    }
    fs.mkdirSync(
      path.resolve(root, "apps/admin-api/coverage-integration"),
      { recursive: true },
    );
    fs.writeFileSync(
      path.resolve(
        root,
        "apps/admin-api/coverage-integration/coverage-final.json",
      ),
      JSON.stringify(integrationRaw),
    );

    const summaries = mergeCoverage({ root, log: () => {} });
    assert.deepEqual(Object.keys(summaries).sort(), [
      "admin-api",
      "server-core",
      "system-core",
    ]);
    for (const name of Object.keys(summaries)) {
      const dir = path.resolve(root, "coverage/merged", name);
      assert.equal(
        fs.existsSync(path.join(dir, "coverage-final.json")),
        true,
      );
      const summary = JSON.parse(
        fs.readFileSync(path.join(dir, "coverage-summary.json"), "utf-8"),
      );
      assert.equal(summary.total.statements.pct, 100);
      assert.equal(summary.total.branches.pct, 100);
    }

    fs.rmSync(
      path.resolve(root, "apps/admin-api/coverage-integration"),
      { recursive: true, force: true },
    );
    assert.throws(
      () => mergeCoverage({ root, log: () => {} }),
      /缺少集成测试覆盖率产物/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
