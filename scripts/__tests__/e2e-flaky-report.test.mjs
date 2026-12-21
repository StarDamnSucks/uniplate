/**
 * @file E2E flaky 摘要脚本单测
 *
 * 覆盖 issue #328 的核心口径：用例总数、Playwright 重试、flaky/失败列表、
 * 跨 attempt 的 login-retry 注解、多报告聚合与 CLI 产物。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  defaultReportFiles,
  discoverReportFiles,
  renderMarkdown,
  summarizeReports,
} from "../e2e-flaky-report.mjs";

const SCRIPT = fileURLToPath(
  new URL("../e2e-flaky-report.mjs", import.meta.url),
);

/** 构造一个完整形状的 Playwright JSON 测试结果 */
function makeResult(retry, status, annotations = []) {
  return {
    workerIndex: 0,
    parallelIndex: 0,
    status,
    duration: 10,
    error: status === "failed" ? { message: "boom" } : undefined,
    errors: [],
    stdout: [],
    stderr: [],
    retry,
    startTime: "2026-12-20T00:00:00.000Z",
    attachments: [],
    annotations,
  };
}

/** 构造一个 Playwright JSON test 对象 */
function makeTest({ status, results = [], annotations = [] }) {
  return {
    timeout: 30_000,
    annotations,
    expectedStatus: status === "skipped" ? "skipped" : "passed",
    projectName: "chromium",
    projectId: "chromium",
    results,
    status,
  };
}

/** 构造一个 Playwright JSON spec 对象 */
function makeSpec(title, testCase, id = title) {
  return {
    tags: [],
    title,
    ok: testCase.status === "expected" || testCase.status === "flaky",
    tests: [testCase],
    id,
    file: "mixed.spec.ts",
    line: 1,
    column: 1,
  };
}

/** 构造包含一个项目、一个文件与可嵌套 describe 的报告 */
function makeReport(fileSuites) {
  return {
    config: {
      rootDir: join(
        fileURLToPath(new URL("../../", import.meta.url)),
        "tests/e2e",
      ),
    },
    suites: [
      {
        title: "mixed.spec.ts",
        file: "mixed.spec.ts",
        column: 1,
        line: 1,
        specs: fileSuites.specs ?? [],
        suites: fileSuites.suites,
      },
    ],
    errors: [],
    stats: {
      startTime: "2026-12-20T00:00:00.000Z",
      duration: 100,
      expected: 0,
      unexpected: 0,
      flaky: 0,
      skipped: 0,
    },
  };
}

/** 混合状态夹具：覆盖首轮通过、重试后通过、重试仍失败与跳过 */
function makeMixedReport() {
  const flaky = makeSpec(
    "重试后通过",
    makeTest({
      status: "flaky",
      results: [
        makeResult(0, "failed", [
          { type: "login-retry", description: "第 1 次登录失败" },
        ]),
        makeResult(1, "passed"),
      ],
      // 模拟 Playwright 用最后一次 attempt 的注解覆盖测试级注解
      annotations: [],
    }),
  );
  const failed = makeSpec(
    "再次失败",
    makeTest({
      status: "unexpected",
      results: [
        makeResult(0, "failed", [
          { type: "login-retry", description: "第 1 次登录失败" },
        ]),
        makeResult(1, "failed", [
          { type: "login-retry", description: "第 2 次登录失败" },
        ]),
      ],
      // 测试级注解与最后一次 attempt 重复，不能再次计入
      annotations: [{ type: "login-retry", description: "重复显示" }],
    }),
  );

  return makeReport({
    specs: [
      makeSpec(
        "普通通过",
        makeTest({ status: "expected", results: [makeResult(0, "passed")] }),
      ),
      makeSpec("跳过", makeTest({ status: "skipped" })),
    ],
    suites: [
      {
        title: "登录",
        file: "mixed.spec.ts",
        column: 1,
        line: 1,
        specs: [flaky, failed],
      },
    ],
  });
}

test("汇总混合状态、Playwright 重试与 attempt 级 login-retry 分布", () => {
  const summary = summarizeReports(
    [makeMixedReport()],
    ["playwright-report/e2e/results.json"],
  );

  assert.equal(summary.reports.length, 1);
  assert.equal(summary.total, 4);
  assert.equal(summary.expected, 1);
  assert.equal(summary.flaky, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.executed, 3);
  assert.equal(summary.playwrightRetries, 2);
  assert.equal(summary.retriedTests, 2);
  assert.equal(summary.flakyRate, 1 / 3);
  assert.equal(summary.status, "unhealthy");

  assert.deepEqual(summary.flakyTests, [
    {
      file: "tests/e2e/mixed.spec.ts",
      title: "登录 › 重试后通过",
      project: "chromium",
      retries: 1,
    },
  ]);
  assert.deepEqual(summary.failedTests, [
    {
      file: "tests/e2e/mixed.spec.ts",
      title: "登录 › 再次失败",
      project: "chromium",
      retries: 1,
    },
  ]);

  assert.equal(summary.loginRetries.count, 3);
  assert.deepEqual(summary.loginRetries.byFile, [
    { file: "tests/e2e/mixed.spec.ts", count: 3 },
  ]);
  assert.deepEqual(summary.loginRetries.byTest, [
    {
      file: "tests/e2e/mixed.spec.ts",
      title: "登录 › 再次失败",
      project: "chromium",
      count: 2,
    },
    {
      file: "tests/e2e/mixed.spec.ts",
      title: "登录 › 重试后通过",
      project: "chromium",
      count: 1,
    },
  ]);
});

test("Markdown 摘要包含总数、重试、flaky/失败列表与 login-retry 分布", () => {
  const summary = summarizeReports([makeMixedReport()]);
  const markdown = renderMarkdown(summary);

  assert.match(markdown, /E2E flaky 摘要/);
  assert.match(markdown, /\| 用例总数 \| 4 \|/);
  assert.match(markdown, /\| flaky 率 \| 33\.33% \|/);
  assert.match(markdown, /登录 › 重试后通过/);
  assert.match(markdown, /登录 › 再次失败/);
  assert.match(markdown, /login-retry/);
  assert.match(markdown, /\| tests\/e2e\/mixed\.spec\.ts \| 3 \|/);
});

test("Markdown 转义含竖线、换行与反引号的用例标题和文件路径", () => {
  const report = makeReport({ specs: [] });
  const spec = makeSpec(
    "标题 | 带竖线\n和换行",
    makeTest({
      status: "flaky",
      results: [
        makeResult(0, "failed", [
          { type: "login-retry", description: "登录失败一次" },
        ]),
        makeResult(1, "passed"),
      ],
    }),
  );
  spec.file = "weird | `name`.spec.ts";
  report.suites[0].specs.push(spec);

  const summary = summarizeReports([report]);
  const markdown = renderMarkdown(summary);

  const bullet = markdown
    .split("\n")
    .find(
      (line) => line.startsWith("- ") && line.includes("标题 | 带竖线 和换行"),
    );
  assert.ok(bullet, "flaky 列表条目应压成单行并保留标题文字");
  assert.ok(
    bullet.includes("``tests/e2e/weird | `name`.spec.ts``"),
    "文件路径含反引号时应使用更长的行内代码围栏",
  );

  assert.ok(
    markdown.includes("| tests/e2e/weird \\| `name`.spec.ts | 1 |"),
    "byFile 表格应转义文件路径中的竖线",
  );
  assert.ok(
    markdown.includes(
      "| tests/e2e/weird \\| `name`.spec.ts | 标题 \\| 带竖线 和换行 | 1 |",
    ),
    "byTest 表格应转义文件和用例标题中的竖线并折叠换行",
  );
});

test("全部跳过或零用例时不返回 healthy 且不产生 NaN", () => {
  const report = makeReport({
    specs: [makeSpec("跳过", makeTest({ status: "skipped" }))],
  });
  const summary = summarizeReports([report]);

  assert.equal(summary.total, 1);
  assert.equal(summary.executed, 0);
  assert.equal(summary.flakyRate, 0);
  assert.equal(summary.status, "no-data");
  assert.doesNotMatch(renderMarkdown(summary), /NaN/);

  const empty = summarizeReports([makeReport({ specs: [] })]);
  assert.equal(empty.total, 0);
  assert.equal(empty.executed, 0);
  assert.equal(empty.flakyRate, 0);
  assert.equal(empty.status, "no-data");
});

test("报告级全局错误标为 unhealthy 并写入摘要", () => {
  const report = makeReport({
    specs: [
      makeSpec(
        "普通通过",
        makeTest({ status: "expected", results: [makeResult(0, "passed")] }),
      ),
    ],
  });
  report.errors = [{ message: "global setup failed" }];

  const summary = summarizeReports(
    [report],
    ["playwright-report/e2e/results.json"],
  );
  assert.equal(summary.status, "unhealthy");
  assert.deepEqual(summary.reportErrors, [
    {
      report: "playwright-report/e2e/results.json",
      message: "global setup failed",
    },
  ]);
  assert.match(renderMarkdown(summary), /global setup failed/);
});

test("多份报告聚合且仅 login-retry 警告不判为 unhealthy", () => {
  const expected = makeReport({
    specs: [
      makeSpec(
        "带登录重试的通过用例",
        makeTest({
          status: "expected",
          results: [
            makeResult(0, "passed", [
              { type: "login-retry", description: "登录失败一次" },
            ]),
          ],
        }),
      ),
    ],
  });
  const flaky = makeReport({
    specs: [
      makeSpec(
        "分片中的 flaky",
        makeTest({
          status: "flaky",
          results: [makeResult(0, "failed"), makeResult(1, "passed")],
        }),
      ),
    ],
  });

  const summary = summarizeReports([expected, flaky], ["a.json", "b.json"]);
  assert.equal(summary.total, 2);
  assert.equal(summary.expected, 1);
  assert.equal(summary.flaky, 1);
  assert.equal(summary.loginRetries.count, 1);
  assert.equal(summary.status, "unhealthy");

  const warning = summarizeReports([expected], ["a.json"]);
  assert.equal(warning.status, "warning");
  assert.equal(warning.flakyRate, 0);
});

test("同一用例跨报告只计一次，状态按失败 > flaky > 通过合并", () => {
  const passed = makeReport({
    specs: [
      makeSpec(
        "重复用例",
        makeTest({
          status: "expected",
          results: [makeResult(0, "passed")],
        }),
      ),
    ],
  });
  const flaky = makeReport({
    specs: [
      makeSpec(
        "重复用例",
        makeTest({
          status: "flaky",
          results: [makeResult(0, "failed"), makeResult(1, "passed")],
        }),
      ),
    ],
  });
  const failed = makeReport({
    specs: [
      makeSpec(
        "重复用例",
        makeTest({
          status: "unexpected",
          results: [makeResult(0, "failed"), makeResult(1, "failed")],
        }),
      ),
    ],
  });

  const merged = summarizeReports([passed, flaky], ["a.json", "b.json"]);
  assert.equal(merged.total, 1);
  assert.equal(merged.executed, 1);
  assert.equal(merged.expected, 0);
  assert.equal(merged.flaky, 1);
  assert.equal(merged.failed, 0);
  assert.equal(merged.flakyRate, 1);
  assert.equal(merged.playwrightRetries, 1);
  assert.equal(merged.retriedTests, 1);
  assert.equal(merged.flakyTests.length, 1);
  assert.equal(merged.flakyTests[0].retries, 1);

  const repeatedFlaky = summarizeReports([flaky, flaky], ["a.json", "b.json"]);
  assert.equal(repeatedFlaky.total, 1);
  assert.equal(repeatedFlaky.flaky, 1);
  assert.equal(repeatedFlaky.playwrightRetries, 2);
  assert.equal(repeatedFlaky.flakyTests.length, 1);
  assert.equal(repeatedFlaky.flakyTests[0].retries, 2);

  const withFailure = summarizeReports(
    [passed, flaky, failed],
    ["a.json", "b.json", "c.json"],
  );
  assert.equal(withFailure.total, 1);
  assert.equal(withFailure.failed, 1);
  assert.equal(withFailure.flaky, 0);
  assert.equal(withFailure.expected, 0);
  assert.equal(withFailure.failedTests.length, 1);
  assert.equal(withFailure.flakyTests.length, 0);
});

test("默认摘要只读取标准 e2e 报告，不混入旧分片或 CI 目录", () => {
  const root = mkdtempSync(join(tmpdir(), "uniplate-flaky-default-"));
  const reportRoot = join(root, "playwright-report");
  try {
    for (const dir of ["e2e", "e2e-shard-1", "e2e-smoke"]) {
      mkdirSync(join(reportRoot, dir), { recursive: true });
      writeFileSync(join(reportRoot, dir, "results.json"), "{}");
    }

    assert.deepEqual(defaultReportFiles(reportRoot), [
      join(reportRoot, "e2e", "results.json"),
    ]);
    assert.deepEqual(discoverReportFiles(reportRoot), [
      join(reportRoot, "e2e", "results.json"),
      join(reportRoot, "e2e-shard-1", "results.json"),
      join(reportRoot, "e2e-smoke", "results.json"),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("discoverReportFiles 只发现 e2e* 目录下完整的 results.json", () => {
  const root = mkdtempSync(join(tmpdir(), "uniplate-flaky-discover-"));
  const reportRoot = join(root, "playwright-report");
  try {
    for (const dir of ["e2e", "e2e-shard-2", "other"]) {
      mkdirSync(join(reportRoot, dir), { recursive: true });
      writeFileSync(join(reportRoot, dir, "results.json"), "{}");
    }
    mkdirSync(join(reportRoot, "e2e-shard-1"), { recursive: true });
    mkdirSync(join(reportRoot, "e2e-empty"), { recursive: true });

    assert.deepEqual(discoverReportFiles(reportRoot), [
      join(reportRoot, "e2e", "results.json"),
      join(reportRoot, "e2e-shard-2", "results.json"),
    ]);
    assert.deepEqual(discoverReportFiles(join(root, "missing")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI 读取报告、写出摘要文件并追加 GITHUB_STEP_SUMMARY", () => {
  const root = mkdtempSync(join(tmpdir(), "uniplate-flaky-cli-"));
  try {
    const reportFile = join(root, "results.json");
    const outputDir = join(root, "out");
    const githubSummary = join(root, "step-summary.md");
    writeFileSync(reportFile, JSON.stringify(makeMixedReport()));

    const result = spawnSync(
      process.execPath,
      [SCRIPT, reportFile, "--output-dir", outputDir],
      {
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: githubSummary },
      },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /E2E flaky 摘要/);
    assert.match(result.stdout, /登录 › 重试后通过/);

    assert.equal(existsSync(join(outputDir, "e2e-flaky-summary.json")), true);
    assert.equal(existsSync(join(outputDir, "e2e-flaky-summary.md")), true);
    const written = JSON.parse(
      readFileSync(join(outputDir, "e2e-flaky-summary.json"), "utf8"),
    );
    assert.equal(written.total, 4);
    assert.equal(written.loginRetries.count, 3);
    assert.match(
      readFileSync(githubSummary, "utf8"),
      /E2E flaky 摘要[\s\S]*登录 › 重试后通过/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI 对报告级错误仍写出摘要但非零退出", () => {
  const root = mkdtempSync(join(tmpdir(), "uniplate-flaky-cli-error-"));
  try {
    const reportFile = join(root, "results.json");
    const outputDir = join(root, "out");
    const report = makeReport({
      specs: [
        makeSpec(
          "普通通过",
          makeTest({ status: "expected", results: [makeResult(0, "passed")] }),
        ),
      ],
    });
    report.errors = [{ message: "global teardown failed" }];
    writeFileSync(reportFile, JSON.stringify(report));

    const result = spawnSync(
      process.execPath,
      [SCRIPT, reportFile, "--output-dir", outputDir],
      { encoding: "utf8" },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /报告级错误|unhealthy/);
    assert.equal(existsSync(join(outputDir, "e2e-flaky-summary.json")), true);
    const written = JSON.parse(
      readFileSync(join(outputDir, "e2e-flaky-summary.json"), "utf8"),
    );
    assert.equal(written.status, "unhealthy");
    assert.equal(written.reportErrors[0].message, "global teardown failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI 对缺失与损坏的报告明确失败", () => {
  const root = mkdtempSync(join(tmpdir(), "uniplate-flaky-cli-invalid-"));
  try {
    const brokenFile = join(root, "broken.json");
    writeFileSync(brokenFile, "{not-json");

    const missing = spawnSync(
      process.execPath,
      [SCRIPT, join(root, "missing.json"), "--output-dir", join(root, "out")],
      { encoding: "utf8" },
    );
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /不存在/);

    const broken = spawnSync(
      process.execPath,
      [SCRIPT, brokenFile, "--output-dir", join(root, "out")],
      { encoding: "utf8" },
    );
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /无法解析 Playwright JSON 报告/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
