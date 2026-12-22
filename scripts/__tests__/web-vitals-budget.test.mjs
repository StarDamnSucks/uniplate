/**
 * @file Web Vitals 性能预算与门禁测试
 *
 * 守住三件事：
 *  1. 中位数汇总与阈值判定逻辑正确（超限必须判失败）；
 *  2. 预算文件覆盖关键页面且 LCP 目标不超过 2.5s；
 *  3. CI 必需检查 e2e 作业确实执行 pnpm test:web-vitals。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  evaluateWebVitals,
  formatWebVitalsChecks,
  median,
  summarizeSamples,
} from "../../tests/shared/web-vitals-budget.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const BUDGET_FILE = path.join(ROOT, "tests/performance/web-vitals-budget.json");

test("median 对奇偶长度都返回中位数，空数组返回 NaN", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([10, 2, 4, 8]), 6);
  assert.ok(Number.isNaN(median([])));
});

test("summarizeSamples 逐指标取中位数并拒绝空采样", () => {
  const summary = summarizeSamples([
    { lcpMs: 1000, inpMs: 50, cls: 0.01 },
    { lcpMs: 3000, inpMs: 300, cls: 0.2 },
    { lcpMs: 1200, inpMs: 80, cls: 0.02 },
  ]);
  assert.deepEqual(summary, { lcpMs: 1200, inpMs: 80, cls: 0.02 });
  assert.throws(() => summarizeSamples([]), /至少需要 1 个采样/);
});

test("evaluateWebVitals 在超限或非法值时判失败", () => {
  const budget = { lcpMs: 2500, inpMs: 200, cls: 0.1 };
  const pass = evaluateWebVitals({ lcpMs: 2500, inpMs: 200, cls: 0.1 }, budget);
  assert.equal(
    pass.every((item) => item.ok),
    true,
  );

  const lcpFail = evaluateWebVitals(
    { lcpMs: 2501, inpMs: 100, cls: 0.05 },
    budget,
  );
  assert.equal(lcpFail.find((item) => item.metric === "lcpMs")?.ok, false);

  const clsFail = evaluateWebVitals(
    { lcpMs: 1000, inpMs: 100, cls: 0.11 },
    budget,
  );
  assert.equal(clsFail.find((item) => item.metric === "cls")?.ok, false);

  const invalid = evaluateWebVitals(
    { lcpMs: Number.NaN, inpMs: 100, cls: 0.05 },
    budget,
  );
  assert.equal(invalid.find((item) => item.metric === "lcpMs")?.ok, false);
});

test("formatWebVitalsChecks 用 ✔/✖ 标出超限项", () => {
  const output = formatWebVitalsChecks(
    "/auth/login",
    evaluateWebVitals(
      { lcpMs: 2600, inpMs: 100, cls: 0.05 },
      { lcpMs: 2500, inpMs: 200, cls: 0.1 },
    ),
  );
  assert.match(output, /✖ \/auth\/login lcpMs: 2600ms \/ 2500ms/);
  assert.match(output, /✔ \/auth\/login inpMs: 100ms \/ 200ms/);
});

test("预算文件覆盖关键页面，LCP 目标不超过 2.5s", () => {
  const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, "utf8"));
  assert.ok(Number.isInteger(budget.sampleCount) && budget.sampleCount >= 3);
  for (const route of ["/auth/login", "/dashboard/default", "/system/users"]) {
    const page = budget.pages[route];
    assert.ok(page, `预算缺少关键页面 ${route}`);
    assert.ok(page.lcpMs <= 2500, `${route} LCP 预算超过 2.5s`);
    assert.ok(page.inpMs > 0 && page.cls > 0);
  }
});

test("CI 必需检查 e2e 作业执行 Web Vitals 预算", () => {
  const ci = fs.readFileSync(
    path.join(ROOT, ".github/workflows/ci.yml"),
    "utf8",
  );
  const e2eJob = ci.match(/\n {2}e2e:\n([\s\S]*?)(?=\n {2}[a-z-]+:\n)/)?.[1];
  assert.ok(e2eJob, "ci.yml 缺少 e2e 作业");
  assert.match(e2eJob, /run: pnpm test:web-vitals/);
});
