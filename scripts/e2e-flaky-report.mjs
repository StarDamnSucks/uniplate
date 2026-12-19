#!/usr/bin/env node
/**
 * @file E2E flaky 统计与摘要
 *
 * 读取 Playwright JSON 报告，汇总用例结果、重试次数、flaky / 失败列表，
 * 以及 login-retry 注解的数量与分布。脚本只做观测与汇总，不改变
 * loginAs 的重试策略，也不新增测试失败门禁。
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

const REPO_ROOT = repoRoot();
const DEFAULT_REPORT_ROOT = "playwright-report";
const SUMMARY_BASENAME = "e2e-flaky-summary";

/** 统一路径分隔符，保证报告产物在跨平台下展示一致 */
function toPosixPath(value) {
  return value.replace(/\\/g, "/");
}

/**
 * 把 Playwright 报告中相对 rootDir 的文件路径转为仓库相对路径
 *
 * @param {string} file - 报告中的规范文件位置
 * @param {string | undefined} rootDir - 报告 config.rootDir
 * @returns {string}
 */
function displayReportFile(file, rootDir) {
  const normalized = toPosixPath(file);
  if (!normalized) return "";

  const absolute = path.isAbsolute(normalized)
    ? normalized
    : rootDir && path.isAbsolute(rootDir)
      ? path.resolve(rootDir, normalized)
      : null;
  if (absolute) {
    const relative = path.relative(REPO_ROOT, absolute);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return toPosixPath(relative);
    }
  }
  return normalized.replace(/^\.\//, "");
}

/**
 * 把展示路径转为适合摘要输出的仓库相对路径
 *
 * @param {string} file - 报告文件绝对路径
 * @returns {string}
 */
function displayInputPath(file) {
  const relative = path.relative(REPO_ROOT, file);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? toPosixPath(relative)
    : toPosixPath(file);
}

/**
 * 统计一份报告内某个用例的 Playwright 重试次数
 *
 * @param {Array<Record<string, unknown>>} results - test.results
 * @returns {number}
 */
function countPlaywrightRetries(results) {
  return results.filter((result, index) =>
    typeof result.retry === "number" ? result.retry > 0 : index > 0,
  ).length;
}

/**
 * 统计一份报告内某个用例的 login-retry 注解数
 *
 * Playwright 在重试结束后会用最后一个结果覆盖 test.annotations，因此必须
 * 优先按每次 attempt 的 result.annotations 汇总；只有没有任何 result 时
 * 才回退到测试级注解，避免重复计数。
 *
 * @param {Record<string, any>} testCase - JSON 报告中的 test
 * @returns {number}
 */
function countLoginRetries(testCase) {
  const results = Array.isArray(testCase.results) ? testCase.results : [];
  const annotations = Array.isArray(testCase.annotations)
    ? testCase.annotations
    : [];
  const source =
    results.length > 0
      ? results.flatMap((result) =>
          Array.isArray(result.annotations) ? result.annotations : [],
        )
      : annotations;
  return source.filter((annotation) => annotation?.type === "login-retry")
    .length;
}

/**
 * 汇总 Playwright JSON 报告
 *
 * @param {Array<Record<string, any>>} reports - 已解析的 JSON 报告
 * @param {string[]} [reportPaths] - 报告来源路径，用于摘要留痕
 * @returns {Record<string, any>}
 */
export function summarizeReports(reports, reportPaths = []) {
  if (!Array.isArray(reports)) {
    throw new Error("reports 必须是 Playwright JSON 报告数组");
  }

  let expected = 0;
  let flaky = 0;
  let failed = 0;
  let skipped = 0;
  let playwrightRetries = 0;
  let retriedTests = 0;
  let loginRetryCount = 0;

  /** @type {Array<Record<string, any>>} */
  const flakyTests = [];
  /** @type {Array<Record<string, any>>} */
  const failedTests = [];
  /** @type {Map<string, { file: string, count: number }>} */
  const loginRetryByFile = new Map();
  /** @type {Map<string, { file: string, title: string, project: string, count: number }>} */
  const loginRetryByTest = new Map();

  /**
   * 遍历 suite 并收集其中的 spec
   *
   * Playwright JSON 报告顶层 suites 是文件级 suite，describe 在更内层；
   * 因此只把 depth > 0 的 suite.title 拼进用例名，避免把文件名重复带入。
   *
   * @param {Record<string, any>} suite - JSON 报告中的 suite
   * @param {string[]} describeTitles - 外层 describe 标题
   * @param {number} depth - 当前 suite 深度
   * @param {Record<string, any>} report - 所属报告
   */
  function visitSuite(suite, describeTitles, depth, report) {
    const nextTitles =
      depth > 0 && suite.title
        ? [...describeTitles, suite.title]
        : describeTitles;
    const rootDir = report.config?.rootDir;

    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      const file = displayReportFile(spec.file || suite.file || "", rootDir);
      const tests = Array.isArray(spec.tests) ? spec.tests : [];
      for (const testCase of tests) {
        const status = testCase.status;
        if (status === "flaky") flaky += 1;
        else if (status === "unexpected") failed += 1;
        else if (status === "skipped") skipped += 1;
        else expected += 1;

        const results = Array.isArray(testCase.results) ? testCase.results : [];
        const retries = countPlaywrightRetries(results);
        playwrightRetries += retries;
        if (retries > 0) retriedTests += 1;

        const title = [...nextTitles, spec.title].filter(Boolean).join(" › ");
        const project = testCase.projectName || "";
        const item = { file, title, project, retries };
        if (status === "flaky") flakyTests.push(item);
        else if (status === "unexpected") failedTests.push(item);

        const loginRetries = countLoginRetries(testCase);
        if (loginRetries > 0) {
          loginRetryCount += loginRetries;
          const fileKey = file;
          const existingFile = loginRetryByFile.get(fileKey);
          if (existingFile) existingFile.count += loginRetries;
          else loginRetryByFile.set(fileKey, { file, count: loginRetries });

          const testKey = `${file}\u0000${title}\u0000${project}`;
          const existingTest = loginRetryByTest.get(testKey);
          if (existingTest) existingTest.count += loginRetries;
          else
            loginRetryByTest.set(testKey, {
              file,
              title,
              project,
              count: loginRetries,
            });
        }
      }
    }

    for (const child of Array.isArray(suite.suites) ? suite.suites : []) {
      visitSuite(child, nextTitles, depth + 1, report);
    }
  }

  for (const report of reports) {
    if (!report || !Array.isArray(report.suites)) {
      throw new Error("不是有效的 Playwright JSON 报告：缺少 suites 数组");
    }
    for (const suite of report.suites) {
      visitSuite(suite, [], 0, report);
    }
  }

  const total = expected + flaky + failed + skipped;
  const executed = total - skipped;
  const flakyRate = executed > 0 ? flaky / executed : 0;
  const status =
    failed > 0 || flaky > 0
      ? "unhealthy"
      : loginRetryCount > 0
        ? "warning"
        : "healthy";

  /** 按文件、用例、项目排序，保证相同输入得到稳定摘要 */
  const byTestAndFile = (a, b) =>
    a.file.localeCompare(b.file) ||
    a.title.localeCompare(b.title) ||
    a.project.localeCompare(b.project);

  flakyTests.sort(byTestAndFile);
  failedTests.sort(byTestAndFile);

  const byFile = [...loginRetryByFile.values()].sort(
    (a, b) => b.count - a.count || a.file.localeCompare(b.file),
  );
  const byTest = [...loginRetryByTest.values()].sort(
    (a, b) => b.count - a.count || byTestAndFile(a, b),
  );

  return {
    generatedAt: new Date().toISOString(),
    reports: [...reportPaths],
    total,
    expected,
    flaky,
    failed,
    skipped,
    executed,
    flakyRate,
    status,
    playwrightRetries,
    retriedTests,
    flakyTests,
    failedTests,
    loginRetries: {
      count: loginRetryCount,
      byFile,
      byTest,
    },
  };
}

/**
 * 渲染便于终端与 GitHub Job Summary 阅读的 Markdown
 *
 * @param {Record<string, any>} summary - summarizeReports() 的结果
 * @returns {string}
 */
export function renderMarkdown(summary) {
  const statusLabel =
    summary.status === "healthy"
      ? "健康"
      : summary.status === "warning"
        ? "需要关注（有 login-retry，尚无测试失败或 flaky）"
        : "需要处理";
  const lines = [
    "# E2E flaky 摘要",
    "",
    `状态：**${statusLabel}**`,
    "",
    "## 指标",
    "",
    "| 指标 | 数值 |",
    "| --- | --- |",
    `| 用例总数 | ${summary.total} |`,
    `| 首轮通过 | ${summary.expected} |`,
    `| flaky（重试后通过） | ${summary.flaky} |`,
    `| 失败 | ${summary.failed} |`,
    `| 跳过 | ${summary.skipped} |`,
    `| 执行用例 | ${summary.executed} |`,
    `| flaky 率 | ${(summary.flakyRate * 100).toFixed(2)}% |`,
    `| Playwright 重试次数 | ${summary.playwrightRetries} |`,
    `| 有重试的用例 | ${summary.retriedTests} |`,
    `| login-retry 注解数 | ${summary.loginRetries.count} |`,
    "",
    "## flaky 列表（重试后通过）",
    "",
  ];

  if (summary.flakyTests.length === 0) {
    lines.push("无。");
  } else {
    for (const item of summary.flakyTests) {
      lines.push(
        `- \`${item.file}\` › ${item.title}（${item.project || "未知项目"}，重试 ${item.retries} 次）`,
      );
    }
  }

  lines.push("", "## 失败列表", "");
  if (summary.failedTests.length === 0) {
    lines.push("无。");
  } else {
    for (const item of summary.failedTests) {
      lines.push(
        `- \`${item.file}\` › ${item.title}（${item.project || "未知项目"}，重试 ${item.retries} 次）`,
      );
    }
  }

  lines.push("", "## login-retry 注解分布", "");
  if (summary.loginRetries.count === 0) {
    lines.push("无。");
  } else {
    lines.push(
      `共 ${summary.loginRetries.count} 个。`,
      "",
      "按文件：",
      "",
      "| 文件 | 数量 |",
      "| --- | --- |",
    );
    for (const item of summary.loginRetries.byFile) {
      lines.push(`| ${item.file} | ${item.count} |`);
    }
    lines.push(
      "",
      "按用例：",
      "",
      "| 文件 | 用例 | 数量 |",
      "| --- | --- | --- |",
    );
    for (const item of summary.loginRetries.byTest) {
      lines.push(`| ${item.file} | ${item.title} | ${item.count} |`);
    }
  }

  lines.push("", "## 报告文件", "");
  if (summary.reports.length === 0) {
    lines.push("- （未提供路径）");
  } else {
    for (const file of summary.reports) lines.push(`- ${file}`);
  }
  lines.push("", "> 定义：flaky 率 = flaky 用例数 / 执行用例数（不含跳过）。");
  return lines.join("\n");
}

/**
 * 发现 playwright-report 下所有 e2e* 运行目录中的 JSON 报告
 *
 * @param {string} reportRoot - 例如仓库的 playwright-report 目录
 * @returns {string[]} 按目录名排序的报告文件绝对路径
 */
export function discoverReportFiles(reportRoot) {
  if (!existsSync(reportRoot)) return [];

  let entries;
  try {
    entries = readdirSync(reportRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("e2e"))
    .map((entry) => ({
      dir: entry.name,
      file: path.join(reportRoot, entry.name, "results.json"),
    }))
    .filter((entry) => existsSync(entry.file))
    .sort((a, b) => a.dir.localeCompare(b.dir))
    .map((entry) => entry.file);
}

/**
 * 解析命令行参数
 *
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {{ inputs: string[], outputDir: string | null, help: boolean }}
 */
function parseArgs(argv) {
  const result = { inputs: [], outputDir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      result.help = true;
    } else if (arg === "--output-dir") {
      const value = argv[index + 1];
      if (!value) throw new Error("--output-dir 需要一个目录参数");
      result.outputDir = value;
      index += 1;
    } else if (arg.startsWith("--output-dir=")) {
      const value = arg.slice("--output-dir=".length);
      if (!value) throw new Error("--output-dir 需要一个目录参数");
      result.outputDir = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数：${arg}`);
    } else {
      result.inputs.push(arg);
    }
  }
  return result;
}

/**
 * 展开位置参数：支持报告文件、含 results.json 的运行目录和 playwright-report 根目录
 *
 * @param {string[]} inputs - 命令行传入的路径
 * @returns {string[]} 报告文件绝对路径
 */
function resolveInputs(inputs) {
  /** @type {string[]} */
  const files = [];
  for (const input of inputs) {
    const absolute = path.resolve(process.cwd(), input);
    if (!existsSync(absolute)) {
      throw new Error(`报告或目录不存在：${input}`);
    }
    if (!statSync(absolute).isDirectory()) {
      files.push(absolute);
      continue;
    }

    const direct = path.join(absolute, "results.json");
    if (existsSync(direct)) {
      files.push(direct);
      continue;
    }
    const discovered = discoverReportFiles(absolute);
    if (discovered.length === 0) {
      throw new Error(`目录中没有 Playwright JSON 报告：${input}`);
    }
    files.push(...discovered);
  }
  return [...new Set(files)];
}

/** CLI 主流程 */
function run() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        "用法：node scripts/e2e-flaky-report.mjs [报告或运行目录 ...] [--output-dir <dir>]",
        "",
        "不传位置参数时，自动发现 playwright-report/e2e*/results.json。",
        "摘要会写到 <output-dir>/e2e-flaky-summary.{json,md}（默认 playwright-report/），",
        "并在设置 GITHUB_STEP_SUMMARY 时追加到 GitHub Actions Job Summary。",
      ].join("\n"),
    );
    return;
  }

  const inputs =
    options.inputs.length > 0
      ? options.inputs
      : [path.join(REPO_ROOT, DEFAULT_REPORT_ROOT)];
  const reportFiles = resolveInputs(inputs);
  if (reportFiles.length === 0) {
    throw new Error(
      `未发现 Playwright JSON 报告（期望 ${DEFAULT_REPORT_ROOT}/e2e*/results.json）；请先运行 pnpm test:e2e`,
    );
  }

  const reports = reportFiles.map((file) => {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `无法解析 Playwright JSON 报告 ${displayInputPath(file)}：${detail}`,
      );
    }
    return parsed;
  });
  const paths = reportFiles.map(displayInputPath);
  const summary = summarizeReports(reports, paths);
  const markdown = renderMarkdown(summary);
  const outputDir = options.outputDir
    ? path.resolve(process.cwd(), options.outputDir)
    : path.join(REPO_ROOT, DEFAULT_REPORT_ROOT);

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(
    path.join(outputDir, `${SUMMARY_BASENAME}.json`),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  writeFileSync(
    path.join(outputDir, `${SUMMARY_BASENAME}.md`),
    `${markdown}\n`,
  );

  if (process.env["GITHUB_STEP_SUMMARY"]) {
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `${markdown}\n`, "utf8");
  }
  console.log(markdown);
}

if (isMainModule(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(
      `❌ E2E flaky 摘要生成失败：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
