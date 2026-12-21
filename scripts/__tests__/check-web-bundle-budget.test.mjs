/**
 * @file 首屏体积预算门禁单测
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  dynamicEntryChunks,
  evaluateBudgets,
  formatKib,
  gzipSize,
  parseFirstScreenAssets,
  resolveAssetPath,
} from "../check-web-bundle-budget.mjs";

test("formatKib 按 1024 进制换算", () => {
  assert.equal(formatKib(1024), "1.0 KiB");
  assert.equal(formatKib(1536, 0), "2 KiB");
});

test("gzipSize 对重复内容显著小于原始长度", () => {
  const raw = Buffer.from("a".repeat(4096));
  assert.ok(gzipSize(raw) < raw.length);
});

test("parseFirstScreenAssets 只取首屏资源并保持顺序去重", () => {
  const html = `<!doctype html><html><head>
    <link rel="preconnect" href="https://example.com" />
    <link rel="icon" href="/favicon.svg" />
    <link rel="modulepreload" crossorigin href="/assets/vendor.js" />
    <link rel="stylesheet" crossorigin href="/assets/index.css" />
    <link rel="prefetch" href="/assets/lazy.js" />
    <script src="/theme-init.js"></script>
    <script type="module" crossorigin src="/assets/index.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor.js" />
  </head></html>`;

  assert.deepEqual(parseFirstScreenAssets(html), [
    "/assets/vendor.js",
    "/assets/index.css",
    "/theme-init.js",
    "/assets/index.js",
  ]);
});

test("resolveAssetPath 去掉查询串并拒绝外链", () => {
  const dist = path.join("/repo", "apps/admin-web/dist");
  assert.equal(
    resolveAssetPath("/assets/index.js?v=1", dist),
    path.join(dist, "assets/index.js"),
  );
  assert.equal(resolveAssetPath("https://cdn.example.com/a.js", dist), null);
  assert.equal(resolveAssetPath("data:text/javascript,1", dist), null);
});

test("dynamicEntryChunks 只保留动态入口", () => {
  const manifest = {
    "index.html": { file: "assets/index.js", isEntry: true },
    "src/pages/users/page.tsx": {
      file: "assets/page-users.js",
      isDynamicEntry: true,
      css: ["assets/page-users.css"],
    },
  };
  assert.deepEqual(dynamicEntryChunks(manifest), [
    {
      key: "src/pages/users/page.tsx",
      file: "assets/page-users.js",
      css: ["assets/page-users.css"],
    },
  ]);
});

test("evaluateBudgets 在预算内全部通过", () => {
  const budget = {
    firstScreenJsKib: 200,
    firstScreenCssKib: 20,
    firstScreenRequests: 16,
    routeChunkKib: 60,
  };
  const results = evaluateBudgets(
    {
      firstScreenJsBytes: 150 * 1024,
      firstScreenCssBytes: 10 * 1024,
      requestCount: 12,
      routeChunks: [{ key: "a", bytes: 30 * 1024 }],
    },
    budget,
  );
  assert.ok(results.every((result) => result.ok));
  assert.equal(
    results.find((result) => result.label === "最大路由 chunk").detail,
    "a",
  );
});

test("evaluateBudgets 分别标记超限项", () => {
  const budget = {
    firstScreenJsKib: 100,
    firstScreenCssKib: 10,
    firstScreenRequests: 5,
    routeChunkKib: 20,
  };
  const results = evaluateBudgets(
    {
      firstScreenJsBytes: 101 * 1024,
      firstScreenCssBytes: 11 * 1024,
      requestCount: 6,
      routeChunks: [
        { key: "small", bytes: 10 * 1024 },
        { key: "big", bytes: 21 * 1024 },
      ],
    },
    budget,
  );
  assert.deepEqual(
    results.map((result) => [result.label, result.ok]),
    [
      ["首屏 JS", false],
      ["首屏 CSS", false],
      ["首屏请求数", false],
      ["最大路由 chunk", false],
    ],
  );
  assert.equal(results.at(-1).detail, "big");
});
