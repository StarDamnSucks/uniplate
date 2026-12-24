#!/usr/bin/env node
/**
 * @file 首屏与路由 chunk 体积预算门禁
 *
 * 测量口径（与 apps/admin-web/BUNDLE_BUDGET.md 保持一致）：
 * - 首屏资源：`dist/index.html` 中 `rel="modulepreload"` 的 JS、
 *   `rel="stylesheet"` 的 CSS，以及所有带 `src` 的 `<script>`（入口与同步脚本）；
 * - 体积：对文件原始字节做 gzip（node:zlib 默认压缩级别）后的字节数；
 * - 路由 chunk：`dist/.vite/manifest.json` 中 `isDynamicEntry: true` 的 chunk。
 *
 * 预算数值来自 `apps/admin-web/bundle-budget.json`。任一指标超限即退出码 1，
 * CI 与本地使用同一份口径，避免「本地看着没超、CI 却红」。
 *
 * 同时校验构建产物只打包实际使用的 Geist / Geist Mono latin 字体子集，
 * 且 index.html 的字体 preload 不指向未打包的子集（#418）。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

const KIB = 1024;

/**
 * 把字节数格式化为 KiB
 *
 * @param {number} bytes - 字节数
 * @param {number} [digits=1] - 小数位
 * @returns {string}
 */
export function formatKib(bytes, digits = 1) {
  return `${(bytes / KIB).toFixed(digits)} KiB`;
}

/**
 * 计算 gzip 后的字节数
 *
 * @param {Buffer|string} content - 原始内容
 * @returns {number}
 */
export function gzipSize(content) {
  return gzipSync(content).length;
}

/**
 * 解析 index.html 中属于首屏的 JS/CSS 资源
 *
 * 只取 modulepreload、stylesheet 与带 src 的 script；prefetch/preconnect、
 * icon 等非首屏资源不参与预算。返回顺序保持 HTML 中的出现顺序并去重。
 *
 * @param {string} html - index.html 内容
 * @returns {string[]} 资源 URL（原样，可能是绝对路径或外链）
 */
export function parseFirstScreenAssets(html) {
  const assets = [];
  const seen = new Set();
  /** 按出现顺序记录，去重后再分类 */
  const add = (url) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    assets.push(url);
  };

  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = (tag.match(/\brel="([^"]*)"/i)?.[1] ?? "")
      .toLowerCase()
      .split(/\s+/);
    const href = tag.match(/\bhref="([^"]*)"/i)?.[1];
    if (rel.includes("modulepreload") || rel.includes("stylesheet")) {
      add(href);
    }
  }

  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
    add(match[1]);
  }

  return assets;
}

/**
 * 把资源 URL 解析为 dist 内的文件路径
 *
 * 外链（http/https/data/协议相对）不属于本地产物，返回 null。
 *
 * @param {string} url - HTML 中的资源 URL
 * @param {string} distDir - dist 目录绝对路径
 * @returns {string|null}
 */
export function resolveAssetPath(url, distDir) {
  if (!url || /^(?:[a-z]+:)?\/\//i.test(url) || url.startsWith("data:")) {
    return null;
  }
  const clean = url.split(/[?#]/)[0];
  return path.join(distDir, clean.replace(/^\/+/, ""));
}

/**
 * 取 manifest 中的动态入口（路由）chunk
 *
 * @param {Record<string, { file: string, isDynamicEntry?: boolean, css?: string[] }>} manifest - Vite manifest
 * @returns {{ key: string, file: string, css: string[] }[]}
 */
export function dynamicEntryChunks(manifest) {
  return Object.entries(manifest)
    .filter(([, chunk]) => chunk.isDynamicEntry)
    .map(([key, chunk]) => ({
      key,
      file: chunk.file,
      css: chunk.css ?? [],
    }));
}

/** 允许打包的字体文件：Geist 与 Geist Mono 的 latin 常规体（带内容哈希） */
const LATIN_FONT_FILE =
  /(?:^|\/)(geist(?:-mono)?-latin-wght-normal)-[^/]+\.woff2$/;

/** 页面实际使用的字体家族：正文 Geist、等宽 Geist Mono（登录页副标题与日志/用户表格） */
const EXPECTED_FONT_FAMILIES = ["geist", "geist-mono"];

/**
 * 列出 dist 内的 woff2 字体（相对 dist 的 POSIX 路径）
 *
 * @param {string} distDir - dist 目录绝对路径
 * @returns {string[]}
 */
export function listWebFontFiles(distDir) {
  const assetsDir = path.join(distDir, "assets");
  if (!existsSync(assetsDir)) return [];
  return readdirSync(assetsDir, { recursive: true })
    .map((entry) => String(entry).split(path.sep).join("/"))
    .filter((entry) => entry.endsWith(".woff2"))
    .map((entry) => `assets/${entry}`);
}

/**
 * 校验构建产物只包含实际使用的 latin 字体子集
 *
 * 全量引入 @fontsource 会把 cyrillic/latin-ext/vietnamese/symbols2 等子集
 * 一并打进产物；浏览器虽不会下载，但会增加部署体积。同时校验 preload
 * 只指向已打包的字体，避免首屏请求超出实际需要的子集。
 *
 * @param {string[]} fontFiles - dist 内所有 woff2 的相对路径
 * @param {string} html - dist/index.html 内容
 * @returns {{ ok: boolean, errors: string[], shipped: { file: string, family: string }[] }}
 */
export function evaluateWebFonts(fontFiles, html) {
  const errors = [];
  const shipped = [];
  for (const file of fontFiles) {
    const match = LATIN_FONT_FILE.exec(file);
    if (!match) {
      errors.push(`✖ 产物包含未使用的字体子集：${file}`);
      continue;
    }
    shipped.push({
      file,
      family: match[1].startsWith("geist-mono") ? "geist-mono" : "geist",
    });
  }
  for (const family of EXPECTED_FONT_FAMILIES) {
    if (!shipped.some((font) => font.family === family)) {
      errors.push(`✖ 产物缺少 ${family} latin 字体`);
    }
  }

  const seen = new Set();
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel="preload"/i.test(tag) || !/\bas="font"/i.test(tag)) continue;
    const href = tag.match(/\bhref="([^"]*)"/i)?.[1];
    if (!href) continue;
    if (seen.has(href)) {
      errors.push(`✖ 重复的字体 preload：${href}`);
      continue;
    }
    seen.add(href);
    const relative = href.split(/[?#]/)[0].replace(/^\/+/, "");
    if (!shipped.some((font) => font.file === relative)) {
      errors.push(`✖ 字体 preload 指向未打包的字体：${href}`);
    }
  }

  return { ok: errors.length === 0, errors, shipped };
}

/**
 * 对比实测值与预算
 *
 * @param {{ firstScreenJsBytes: number, firstScreenCssBytes: number, requestCount: number, routeChunks: { key: string, bytes: number }[] }} measured - 实测值
 * @param {{ firstScreenJsKib: number, firstScreenCssKib: number, firstScreenRequests: number, routeChunkKib: number }} budget - 预算
 * @returns {{ label: string, actual: number, limit: number, unit: string, ok: boolean, detail?: string }[]}
 */
export function evaluateBudgets(measured, budget) {
  const largestRoute = measured.routeChunks.reduce(
    (max, chunk) => (chunk.bytes > (max?.bytes ?? -1) ? chunk : max),
    null,
  );

  return [
    {
      label: "首屏 JS",
      actual: measured.firstScreenJsBytes / KIB,
      limit: budget.firstScreenJsKib,
      unit: "KiB",
      ok: measured.firstScreenJsBytes / KIB <= budget.firstScreenJsKib,
    },
    {
      label: "首屏 CSS",
      actual: measured.firstScreenCssBytes / KIB,
      limit: budget.firstScreenCssKib,
      unit: "KiB",
      ok: measured.firstScreenCssBytes / KIB <= budget.firstScreenCssKib,
    },
    {
      label: "首屏请求数",
      actual: measured.requestCount,
      limit: budget.firstScreenRequests,
      unit: "",
      ok: measured.requestCount <= budget.firstScreenRequests,
    },
    {
      label: "最大路由 chunk",
      actual: (largestRoute?.bytes ?? 0) / KIB,
      limit: budget.routeChunkKib,
      unit: "KiB",
      ok: (largestRoute?.bytes ?? 0) / KIB <= budget.routeChunkKib,
      detail: largestRoute?.key,
    },
  ];
}

/**
 * 读取一批文件的 gzip 体积
 *
 * @param {string[]} files - 文件绝对路径
 * @returns {{ file: string, bytes: number }[]}
 */
export function measureFiles(files) {
  return files.map((file) => ({
    file,
    bytes: gzipSize(readFileSync(file)),
  }));
}

/**
 * 执行门禁
 *
 * @param {{
 *   webDir?: string,
 *   budgetFile?: string,
 *   write?: (line: string) => void,
 *   writeError?: (line: string) => void
 * }} [options]
 * @returns {number} 退出码
 */
export function run(options = {}) {
  const root = repoRoot();
  const webDir = options.webDir ?? path.join(root, "apps/admin-web");
  const distDir = path.join(webDir, "dist");
  const budgetFile =
    options.budgetFile ?? path.join(webDir, "bundle-budget.json");
  const write = options.write ?? ((line) => console.log(line));
  const writeError = options.writeError ?? ((line) => console.error(line));

  const indexPath = path.join(distDir, "index.html");
  const manifestPath = path.join(distDir, ".vite/manifest.json");

  if (!existsSync(indexPath) || !existsSync(manifestPath)) {
    writeError(
      "✖ 缺少构建产物：请先运行 pnpm -F admin-web build（需要 dist/index.html 与 dist/.vite/manifest.json）",
    );
    return 1;
  }
  if (!existsSync(budgetFile)) {
    writeError(`✖ 缺少预算配置：${path.relative(root, budgetFile)}`);
    return 1;
  }

  const budget = JSON.parse(readFileSync(budgetFile, "utf-8"));
  const html = readFileSync(indexPath, "utf-8");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));

  const assets = parseFirstScreenAssets(html)
    .map((url) => ({ url, file: resolveAssetPath(url, distDir) }))
    .filter((asset) => asset.file !== null);

  const missing = assets.filter((asset) => !existsSync(asset.file));
  if (missing.length > 0) {
    for (const asset of missing) {
      writeError(`✖ index.html 引用的资源不存在：${asset.url}`);
    }
    return 1;
  }

  let firstScreenJsBytes = 0;
  let firstScreenCssBytes = 0;
  for (const asset of assets) {
    const bytes = gzipSize(readFileSync(asset.file));
    if (asset.file.endsWith(".css")) firstScreenCssBytes += bytes;
    else if (asset.file.endsWith(".js")) firstScreenJsBytes += bytes;
  }

  const routeChunks = dynamicEntryChunks(manifest).map((chunk) => {
    const file = path.join(distDir, chunk.file);
    if (!existsSync(file)) {
      throw new Error(`manifest 引用的路由 chunk 不存在：${chunk.file}`);
    }
    return {
      key: chunk.key,
      file: chunk.file,
      bytes: gzipSize(readFileSync(file)),
    };
  });

  const results = evaluateBudgets(
    {
      firstScreenJsBytes,
      firstScreenCssBytes,
      requestCount: assets.length,
      routeChunks,
    },
    budget,
  );

  let failed = false;
  for (const result of results) {
    if (!result.ok) failed = true;
    const actual =
      result.unit === "KiB"
        ? formatKib(result.actual * KIB)
        : String(result.actual);
    const limit =
      result.unit === "KiB"
        ? formatKib(result.limit * KIB)
        : String(result.limit);
    const detail = result.detail ? `（${result.detail}）` : "";
    write(
      `${result.ok ? "✔" : "✖"} ${result.label}${detail}: ${actual} / ${limit}`,
    );
  }

  // 单个路由超限时逐个列出，避免只看最大值不知道是哪个页面
  const overRoute = routeChunks.filter(
    (chunk) => chunk.bytes / KIB > budget.routeChunkKib,
  );
  if (overRoute.length > 0) {
    failed = true;
    for (const chunk of overRoute) {
      writeError(
        `✖ 路由 chunk 超限：${chunk.key} = ${formatKib(chunk.bytes)} > ${formatKib(budget.routeChunkKib * KIB)}`,
      );
    }
  }

  const fontCheck = evaluateWebFonts(listWebFontFiles(distDir), html);
  if (fontCheck.ok) {
    write(`✔ 字体子集：仅打包 ${fontCheck.shipped.length} 个 latin woff2`);
  } else {
    failed = true;
    for (const error of fontCheck.errors) writeError(error);
  }

  if (failed) {
    writeError(
      "\n首屏体积预算未通过：优先拆分/懒加载超限资源，确需调整预算时同步修改 bundle-budget.json 与 BUNDLE_BUDGET.md 并说明原因；字体只允许 Geist / Geist Mono 的 latin 子集",
    );
    return 1;
  }

  write("\n首屏体积预算通过");
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = run();
}
