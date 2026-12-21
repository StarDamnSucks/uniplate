#!/usr/bin/env node
/**
 * @file 合并单测与集成测试覆盖率
 *
 * 把 server-core / system-core / admin-api 的单元测试覆盖率与
 * admin-api 集成测试覆盖率（真实 PostgreSQL/Redis）按包合并，输出到
 * `coverage/merged/<包>/`：
 * - `coverage-final.json`：合并后的原始覆盖率（Istanbul 格式）
 * - `coverage-summary.json`：`check:coverage` 消费的汇总
 *
 * 用法：`pnpm merge:coverage`（先跑 `pnpm test:api:cov` 与
 * `pnpm -F admin-api test:integration`）。
 */
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/** 集成测试覆盖率原始产物（相对仓库根） */
export const INTEGRATION_FINAL =
  "apps/admin-api/coverage-integration/coverage-final.json";

/** 需要与集成覆盖率合并的后端包 */
export const COVERAGE_TARGETS = [
  {
    name: "server-core",
    sourceDir: "packages/server-core/src",
    unitFinal: "packages/server-core/coverage/coverage-final.json",
    mergedDir: "coverage/merged/server-core",
  },
  {
    name: "system-core",
    sourceDir: "packages/system-core/src",
    unitFinal: "packages/system-core/coverage/coverage-final.json",
    mergedDir: "coverage/merged/system-core",
  },
  {
    name: "admin-api",
    sourceDir: "apps/admin-api/src",
    unitFinal: "apps/admin-api/coverage/coverage-final.json",
    mergedDir: "coverage/merged/admin-api",
  },
];

/** 生成位置键，用于合并同一份源码在两次运行中的 statement/function/branch */
function locKey(loc) {
  return `${loc.start.line}:${loc.start.column}:${loc.end.line}:${loc.end.column}`;
}

/** 合并两个命中值（数字或 branches 的命中数组） */
function addHits(base, incoming) {
  if (typeof base === "number" && typeof incoming === "number") {
    return base + incoming;
  }
  if (Array.isArray(base) && Array.isArray(incoming)) {
    const length = Math.max(base.length, incoming.length);
    return Array.from(
      { length },
      (_, index) => (base[index] ?? 0) + (incoming[index] ?? 0),
    );
  }
  return base ?? incoming;
}

/**
 * 合并一个覆盖率映射属性（按源码位置对齐，不依赖数组下标）
 *
 * @param {Record<string, unknown>} baseHits - 基准命中数据
 * @param {Record<string, any>} baseMap - 基准位置表
 * @param {Record<string, unknown>} incomingHits - 待合并命中数据
 * @param {Record<string, any>} incomingMap - 待合并位置表
 * @param {(item: any) => string} keyOf - 从位置表条目生成唯一键
 * @returns {[Record<string, unknown>, Record<string, any>]}
 */
function mergeMapProperty(
  baseHits,
  baseMap,
  incomingHits,
  incomingMap,
  keyOf,
) {
  /** @type {Map<string, { item: any, hits: any }>} */
  const items = new Map();

  for (const [index, item] of Object.entries(baseMap ?? {})) {
    const key = keyOf(item);
    const existed = items.get(key);
    if (existed) {
      existed.hits = addHits(existed.hits, baseHits?.[index]);
    } else {
      items.set(key, { item, hits: baseHits?.[index] });
    }
  }
  for (const [index, item] of Object.entries(incomingMap ?? {})) {
    const key = keyOf(item);
    const existed = items.get(key);
    if (existed) {
      existed.hits = addHits(existed.hits, incomingHits?.[index]);
    } else {
      items.set(key, { item, hits: incomingHits?.[index] });
    }
  }

  const hits = {};
  const map = {};
  let nextIndex = 0;
  for (const { item, hits: itemHits } of items.values()) {
    hits[nextIndex] = itemHits;
    map[nextIndex] = item;
    nextIndex += 1;
  }
  return [hits, map];
}

/**
 * 合并同一源码文件的两次覆盖率
 *
 * @param {Record<string, any>} base - 单测文件覆盖率
 * @param {Record<string, any>} incoming - 集成文件覆盖率
 * @returns {Record<string, any>}
 */
export function mergeFileCoverage(base, incoming) {
  const [s, statementMap] = mergeMapProperty(
    base.s,
    base.statementMap,
    incoming.s,
    incoming.statementMap,
    locKey,
  );
  const [f, fnMap] = mergeMapProperty(
    base.f,
    base.fnMap,
    incoming.f,
    incoming.fnMap,
    (item) => locKey(item.loc ?? item.decl),
  );
  const [b, branchMap] = mergeMapProperty(
    base.b,
    base.branchMap,
    incoming.b,
    incoming.branchMap,
    (item) => locKey(item.locations?.[0] ?? item.loc),
  );

  return {
    ...base,
    path: base.path ?? incoming.path,
    statementMap,
    fnMap,
    branchMap,
    s,
    f,
    b,
  };
}

/** 判断文件路径是否位于指定源码目录内 */
function isWithin(sourceDir, file) {
  return file === sourceDir || file.startsWith(`${sourceDir}${path.sep}`);
}

/**
 * 从原始覆盖率中筛选某个包源码目录内的文件，并规范化为绝对路径键
 *
 * @param {Record<string, any>} raw - coverage-final.json 内容
 * @param {string} sourceDir - 绝对源码目录
 * @param {string} root - 仓库根目录
 * @returns {Record<string, any>}
 */
function pickSourceFiles(raw, sourceDir, root) {
  const out = {};
  for (const [file, coverage] of Object.entries(raw ?? {})) {
    const resolved = path.resolve(root, file);
    if (!isWithin(sourceDir, resolved)) continue;
    out[resolved] = { ...coverage, path: resolved };
  }
  return out;
}

/**
 * 合并单个包的单测与集成覆盖率
 *
 * @param {Record<string, any>} unitRaw - 单测 coverage-final.json
 * @param {Record<string, any>} integrationRaw - 集成 coverage-final.json
 * @param {{ sourceDir: string, root: string }} options
 * @returns {{ merged: Record<string, any>, integrationFileCount: number }}
 */
export function mergeCoverageMaps(
  unitRaw,
  integrationRaw,
  { sourceDir, root },
) {
  const absSourceDir = path.resolve(root, sourceDir);
  const unitFiles = pickSourceFiles(unitRaw, absSourceDir, root);
  const integrationFiles = pickSourceFiles(
    integrationRaw,
    absSourceDir,
    root,
  );
  const merged = { ...unitFiles };

  for (const [file, coverage] of Object.entries(integrationFiles)) {
    merged[file] = merged[file]
      ? mergeFileCoverage(merged[file], coverage)
      : coverage;
  }
  return { merged, integrationFileCount: Object.keys(integrationFiles).length };
}

/** 与 Istanbul 一致的百分比保留两位小数（向下取整） */
export function percent(covered, total) {
  if (total <= 0) return 100;
  return Math.floor((1000 * 100 * covered) / total / 10) / 100;
}

/** 构造单项指标 */
function metric(total, covered) {
  return { total, covered, skipped: 0, pct: percent(covered, total) };
}

/**
 * 计算单个文件的覆盖率汇总
 *
 * 行覆盖率沿用 Istanbul 口径：按 statementMap 的起始行取该行最大命中数。
 *
 * @param {Record<string, any>} coverage
 * @returns {Record<string, ReturnType<typeof metric>>}
 */
export function summarizeFile(coverage) {
  const statements = Object.values(coverage.s ?? {});
  const functions = Object.values(coverage.f ?? {});
  /** @type {Map<number, number>} */
  const lineHits = new Map();
  for (const [index, hits] of Object.entries(coverage.s ?? {})) {
    const location = coverage.statementMap?.[index];
    if (!location) continue;
    const line = location.start.line;
    const previous = lineHits.get(line);
    if (previous === undefined || previous < hits) {
      lineHits.set(line, hits);
    }
  }
  const branches = Object.values(coverage.b ?? {}).flatMap((hits) =>
    Array.isArray(hits) ? hits : [hits],
  );

  return {
    lines: metric(
      lineHits.size,
      [...lineHits.values()].filter((hits) => hits > 0).length,
    ),
    statements: metric(
      statements.length,
      statements.filter((hits) => hits > 0).length,
    ),
    functions: metric(
      functions.length,
      functions.filter((hits) => hits > 0).length,
    ),
    branches: metric(
      branches.length,
      branches.filter((hits) => hits > 0).length,
    ),
  };
}

/**
 * 生成 coverage-summary.json 结构（total + 每个文件）
 *
 * @param {Record<string, any>} merged - 合并后的覆盖率映射
 * @returns {Record<string, any>}
 */
export function summarizeCoverage(merged) {
  /** @type {Record<string, any>} */
  const summary = {};
  const totals = {
    lines: { total: 0, covered: 0, skipped: 0 },
    statements: { total: 0, covered: 0, skipped: 0 },
    functions: { total: 0, covered: 0, skipped: 0 },
    branches: { total: 0, covered: 0, skipped: 0 },
  };

  for (const [file, coverage] of Object.entries(merged)) {
    const fileSummary = summarizeFile(coverage);
    summary[file] = fileSummary;
    for (const name of Object.keys(totals)) {
      totals[name].total += fileSummary[name].total;
      totals[name].covered += fileSummary[name].covered;
      totals[name].skipped += fileSummary[name].skipped;
    }
  }

  const total = {};
  for (const [name, value] of Object.entries(totals)) {
    total[name] = metric(value.total, value.covered);
  }
  return { total, ...summary };
}

/**
 * 执行合并：读取单测与集成原始覆盖率，写出各包合并报告
 *
 * @param {{ root?: string, log?: (message: string) => void }} [options]
 * @returns {Record<string, { total: Record<string, any> }>} 各包合并汇总
 */
export function mergeCoverage(options = {}) {
  const root = options.root ?? repoRoot();
  const log = options.log ?? console.log;
  const integrationPath = path.resolve(root, INTEGRATION_FINAL);
  if (!fs.existsSync(integrationPath)) {
    throw new Error(
      `缺少集成测试覆盖率产物 ${INTEGRATION_FINAL}，请先运行 pnpm -F admin-api test:integration`,
    );
  }
  const integrationRaw = JSON.parse(fs.readFileSync(integrationPath, "utf-8"));
  if (Object.keys(integrationRaw).length === 0) {
    throw new Error(`集成测试覆盖率产物为空：${INTEGRATION_FINAL}`);
  }

  const summaries = {};
  for (const target of COVERAGE_TARGETS) {
    const unitPath = path.resolve(root, target.unitFinal);
    if (!fs.existsSync(unitPath)) {
      throw new Error(
        `缺少 ${target.name} 单测覆盖率产物 ${target.unitFinal}，请先运行 pnpm test:api:cov`,
      );
    }
    const unitRaw = JSON.parse(fs.readFileSync(unitPath, "utf-8"));
    const { merged, integrationFileCount } = mergeCoverageMaps(
      unitRaw,
      integrationRaw,
      { sourceDir: target.sourceDir, root },
    );
    if (integrationFileCount === 0) {
      throw new Error(
        `集成测试覆盖率中未找到 ${target.sourceDir} 的源码，请检查 integration coverage 的 include/alias 配置`,
      );
    }

    const summary = summarizeCoverage(merged);
    const outputDir = path.resolve(root, target.mergedDir);
    fs.rmSync(outputDir, { recursive: true, force: true });
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(
      path.join(outputDir, "coverage-final.json"),
      `${JSON.stringify(merged, null, 2)}\n`,
      "utf-8",
    );
    fs.writeFileSync(
      path.join(outputDir, "coverage-summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      "utf-8",
    );

    summaries[target.name] = summary;
    const { lines, statements, functions, branches } = summary.total;
    log(
      `✔ ${target.name}: 合并 ${Object.keys(merged).length} 个文件` +
        `（集成命中 ${integrationFileCount} 个）；` +
        `lines ${lines.pct}% / statements ${statements.pct}% / ` +
        `functions ${functions.pct}% / branches ${branches.pct}%`,
    );
  }
  return summaries;
}

if (isMainModule(import.meta.url)) {
  try {
    mergeCoverage();
  } catch (error) {
    console.error(
      `✖ 覆盖率合并失败：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
