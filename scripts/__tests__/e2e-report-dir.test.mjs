/**
 * @file E2E 报告目录命名单测
 *
 * 覆盖 issue #342：并行分片时即使全局设置 E2E_REPORT_DIR，
 * 每个 shard 也必须落到独立报告目录。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { resolveE2eReportDir } from "../../tests/shared/e2e-report.mjs";

test("默认报告目录为 e2e", () => {
  assert.equal(resolveE2eReportDir({}), "e2e");
  assert.equal(resolveE2eReportDir({ E2E_REPORT_DIR: "   " }), "e2e");
});

test("仅分片时使用 e2e-shard-N", () => {
  assert.equal(resolveE2eReportDir({ E2E_SHARD_INDEX: "2" }), "e2e-shard-2");
});

test("仅设置 E2E_REPORT_DIR 时保持冒烟 / 关键路径的独立命名", () => {
  assert.equal(
    resolveE2eReportDir({ E2E_REPORT_DIR: "e2e-smoke" }),
    "e2e-smoke",
  );
  assert.equal(
    resolveE2eReportDir({ E2E_REPORT_DIR: "e2e-critical" }),
    "e2e-critical",
  );
});

test("E2E_REPORT_DIR 与分片同时设置时追加 shard 后缀", () => {
  assert.equal(
    resolveE2eReportDir({
      E2E_REPORT_DIR: "e2e-ci",
      E2E_SHARD_INDEX: "3",
    }),
    "e2e-ci-shard-3",
  );
});
