#!/usr/bin/env node
/**
 * @file 覆盖率门禁
 *
 * 读取各包 coverage/coverage-summary.json，校验全局阈值与关键文件阈值。
 * 默认 `--max-age=1440`（24 小时）：产物早于源码修改或超过时长即失败，
 * 避免「上次跑过后又改了代码」产生假绿。
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot, walk } from "./lib/repo.mjs";

const METRICS = ["statements", "branches", "functions", "lines"];
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * 判断覆盖率产物是否过期
 *
 * @param {{ summaryMtime: number, latestSourceMtime: number, now: number, maxAgeMs: number }} input
 * @returns {boolean}
 */
export function isCoverageStale({
  summaryMtime,
  latestSourceMtime,
  now,
  maxAgeMs,
}) {
  if (summaryMtime < latestSourceMtime) return true;
  return maxAgeMs > 0 && now - summaryMtime > maxAgeMs;
}

/**
 * 按包名 + 文件全路径查找 critical 记录，避免同名文件串包
 *
 * @param {Record<string, unknown>} summary
 * @param {string} packageName
 * @param {string} file
 * @returns {string | null}
 */
export function findCriticalKey(summary, packageName, file) {
  const suffix = `/${packageName}/${file.replace(/^\/+/, "")}`;
  const matches = Object.keys(summary).filter((key) =>
    key.split(path.sep).join("/").endsWith(suffix),
  );
  if (matches.length > 1) {
    throw new Error(
      `critical ${packageName}/${file} 匹配到 ${matches.length} 条覆盖率记录，请确认路径唯一`,
    );
  }
  return matches[0] ?? null;
}

/** 解析 `--max-age=分钟`；缺省 24 小时，0 表示关闭绝对时长检查 */
function parseMaxAgeMs(argv) {
  const arg = argv.find((item) => item.startsWith("--max-age="));
  if (!arg) return DEFAULT_MAX_AGE_MS;
  const minutes = Number(arg.slice("--max-age=".length));
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error("--max-age 必须是非负分钟数");
  }
  return minutes * 60 * 1000;
}

/** 目录内最新源码 mtime；目录不存在或没有可计源码时返回 null */
export function latestSourceMtime(dir) {
  if (!existsSync(dir)) return null;
  let latest = 0;
  let counted = 0;
  for (const file of walk(dir)) {
    // 生成物/入口文件不参与覆盖率统计，也不应让产物显得过期
    if (file.endsWith(".d.ts") || path.basename(file) === "main.ts") continue;
    counted += 1;
    latest = Math.max(latest, statSync(file).mtimeMs);
  }
  return counted === 0 ? null : latest;
}

function run() {
  const root = repoRoot();
  const thresholds = JSON.parse(
    readFileSync(path.join(root, "coverage-thresholds.json"), "utf-8"),
  );
  const maxAgeMs = parseMaxAgeMs(process.argv.slice(2));
  console.log(`覆盖率基线：${thresholds.baseline ?? "未标注"}`);
  const targets = [
    {
      name: "server-core",
      summary: "packages/server-core/coverage/coverage-summary.json",
      source: "packages/server-core/src",
      thresholds: thresholds["server-core"],
    },
    {
      name: "system-core",
      summary: "packages/system-core/coverage/coverage-summary.json",
      source: "packages/system-core/src",
      thresholds: thresholds["system-core"],
    },
    {
      name: "admin-api",
      summary: "apps/admin-api/coverage/coverage-summary.json",
      source: "apps/admin-api/src",
      thresholds: thresholds["admin-api"],
    },
    {
      name: "admin-web",
      summary: "apps/admin-web/coverage/coverage-summary.json",
      source: "apps/admin-web/src",
      thresholds: thresholds["admin-web"],
    },
  ];

  let failed = false;
  /** @type {Map<string, Record<string, any>>} */
  const summaries = new Map();

  for (const target of targets) {
    const file = path.join(root, target.summary);
    if (!existsSync(file)) {
      console.error(`✖ ${target.name}: 缺少覆盖率文件 ${target.summary}`);
      failed = true;
      continue;
    }

    const summaryMtime = statSync(file).mtimeMs;
    const sourceMtime = latestSourceMtime(path.join(root, target.source));
    let targetOk = sourceMtime !== null;

    if (sourceMtime === null) {
      console.error(
        `✖ ${target.name}: 源码目录不存在或为空（${target.source}），覆盖率产物不可信`,
      );
      failed = true;
    } else if (
      isCoverageStale({
        summaryMtime,
        latestSourceMtime: sourceMtime,
        now: Date.now(),
        maxAgeMs,
      })
    ) {
      const reason =
        summaryMtime < sourceMtime
          ? "源码在覆盖率产物之后被修改"
          : `产物超过 ${Math.round(maxAgeMs / 60000)} 分钟`;
      console.error(
        `✖ ${target.name}: 覆盖率产物已过期（${reason}），请重新运行对应 test:cov`,
      );
      targetOk = false;
      failed = true;
    }

    const summary = JSON.parse(readFileSync(file, "utf-8"));
    summaries.set(target.name, summary);
    const total = summary.total ?? {};
    const parts = [];

    for (const metric of METRICS) {
      const actual = Number(total[metric]?.pct ?? 0);
      const threshold = target.thresholds[metric];
      const ok = actual >= threshold;
      if (!ok) {
        targetOk = false;
        failed = true;
      }
      parts.push(
        `${metric} ${actual.toFixed(2)}%/${threshold}% ${ok ? "✔" : "✖"}`,
      );
    }

    console.log(`${targetOk ? "✔" : "✖"} ${target.name}: ${parts.join("  ")}`);
  }

  // 关键文件级阈值：包级 total 会掩盖核心安全/树构建文件的低覆盖
  const criticalFiles = thresholds.criticalFiles ?? [];
  for (const item of criticalFiles) {
    const summary = summaries.get(item.package);
    if (!summary) {
      console.error(`✖ critical ${item.package}/${item.file}: 缺少该包覆盖率`);
      failed = true;
      continue;
    }

    const key = findCriticalKey(summary, item.package, item.file);
    if (!key) {
      console.error(`✖ critical ${item.package}/${item.file}: 未找到覆盖率记录`);
      failed = true;
      continue;
    }

    const parts = [];
    let ok = true;
    for (const metric of Object.keys(item)) {
      if (metric === "package" || metric === "file") continue;
      const threshold = item[metric];
      const actual = Number(summary[key][metric]?.pct ?? 0);
      const passed = actual >= threshold;
      if (!passed) {
        ok = false;
        failed = true;
      }
      parts.push(
        `${metric} ${actual.toFixed(2)}%/${threshold}% ${passed ? "✔" : "✖"}`,
      );
    }
    console.log(
      `${ok ? "✔" : "✖"} critical ${item.package}/${item.file}: ${parts.join("  ")}`,
    );
  }

  if (failed) {
    console.error("\n覆盖率门禁未通过");
    return 1;
  }
  console.log("\n✔ 覆盖率门禁通过");
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exit(run());
  } catch (error) {
    console.error(`✖ 覆盖率门禁失败：${error.message}`);
    process.exit(1);
  }
}
