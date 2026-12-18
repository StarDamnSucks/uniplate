/**
 * @file 工作区包源码级 exports 门禁单测
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  findSourceExportIssues,
  scanSourceWorkspaceExports,
  SOURCE_WORKSPACE_PACKAGES,
} from "../check-workspace-exports.mjs";
import { repoRoot } from "../lib/repo.mjs";

/** 构造一份符合源码级工作区约定的 package.json */
function createPackage(overrides = {}) {
  return {
    name: "@uniplate/contracts",
    private: true,
    main: "./src/index.ts",
    types: "./src/index.ts",
    exports: {
      ".": {
        types: "./src/index.ts",
        default: "./src/index.ts",
      },
      "./client": {
        types: "./src/client.ts",
        default: "./src/client.ts",
      },
      "./server": {
        types: "./src/server.ts",
        default: "./src/server.ts",
      },
      "./package.json": "./package.json",
    },
    scripts: {
      build: "echo no-build",
    },
    ...overrides,
  };
}

test("源码入口、私有标记与 no-build 一致时不报告问题", () => {
  assert.deepEqual(findSourceExportIssues(createPackage(), "@uniplate/contracts"), []);
});

test("main 或 types 改为 dist 产物时逐字段报告", () => {
  const issues = findSourceExportIssues(
    createPackage({ main: "./dist/index.js", types: "./dist/index.d.ts" }),
    "@uniplate/contracts",
  );
  assert.ok(issues.some((issue) => issue.includes("main") && issue.includes("./src/index.ts")));
  assert.ok(issues.some((issue) => issue.includes("types") && issue.includes("./src/index.ts")));
});

test('exports["."] 混入 dist 条件或指向错误时报告', () => {
  const rootCondition = {
    types: "./dist/index.d.ts",
    default: "./dist/index.js",
    import: "./dist/index.mjs",
  };
  const issues = findSourceExportIssues(
    createPackage({
      exports: {
        ".": rootCondition,
        "./package.json": "./package.json",
      },
    }),
    "@uniplate/contracts",
  );
  assert.ok(issues.some((issue) => issue.includes("exports[\".\"]")));
  assert.ok(issues.some((issue) => issue.includes("types") && issue.includes("./src/index.ts")));
  assert.ok(issues.some((issue) => issue.includes("default") && issue.includes("./src/index.ts")));
});

test("任意非白名单子路径导出被拒绝", () => {
  const issues = findSourceExportIssues(
    createPackage({
      exports: {
        ".": {
          types: "./src/index.ts",
          default: "./src/index.ts",
        },
        "./package.json": "./package.json",
        "./dist/*": "./dist/*",
      },
    }),
    "@uniplate/contracts",
  );
  assert.ok(issues.some((issue) => issue.includes("只允许")));
});

test("contracts 缺少 client/server 或指向 dist 时报告", () => {
  const pkg = createPackage();
  const missingClient = { ...pkg.exports };
  delete missingClient["./client"];
  const missingIssues = findSourceExportIssues(
    { ...pkg, exports: missingClient },
    "@uniplate/contracts",
  );
  assert.ok(missingIssues.some((issue) => issue.includes('exports["./client"]') && issue.includes("缺失")));

  const distServerIssues = findSourceExportIssues(
    {
      ...pkg,
      exports: {
        ...pkg.exports,
        "./server": {
          types: "./src/server.ts",
          default: "./dist/server.js",
        },
      },
    },
    "@uniplate/contracts",
  );
  assert.ok(
    distServerIssues.some(
      (issue) => issue.includes('exports["./server"].default') && issue.includes("./src/server.ts"),
    ),
  );
});

test("非 contracts 包不允许额外源码子路径", () => {
  const issues = findSourceExportIssues(
    createPackage({ name: "@uniplate/server-core" }),
    "@uniplate/server-core",
  );
  assert.ok(issues.some((issue) => issue.includes("exports 只允许") && issue.includes('"./client"')));
});

test("build 产出 dist 时拒绝，要求保持 echo no-build", () => {
  const issues = findSourceExportIssues(
    createPackage({ scripts: { build: "tsc -p tsconfig.build.json" } }),
    "@uniplate/contracts",
  );
  assert.ok(issues.some((issue) => issue.includes("scripts.build") && issue.includes("echo no-build")));
});

test("内部源码包必须是 private 且 name 必须匹配", () => {
  const issues = findSourceExportIssues(
    createPackage({ private: false, name: "@uniplate/other" }),
    "@uniplate/contracts",
  );
  assert.ok(issues.some((issue) => issue.includes("private")));
  assert.ok(issues.some((issue) => issue.includes("name")));
});

test("仓库当前三个源码包全部通过门禁", () => {
  const result = scanSourceWorkspaceExports(repoRoot());
  assert.equal(result.checked, SOURCE_WORKSPACE_PACKAGES.length);
  assert.deepEqual(result.issues, []);
});

test("缺失 package.json 或入口文件时 fail-closed", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-exports-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const pkgDir = path.join(root, "packages", "contracts");
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify(createPackage(), null, 2),
  );

  const result = scanSourceWorkspaceExports(root);
  assert.ok(result.issues.some((issue) => issue.includes("packages/contracts") && issue.includes("src/index.ts")));
  assert.ok(result.issues.some((issue) => issue.includes("packages/server-core") && issue.includes("package.json")));
  assert.ok(result.issues.some((issue) => issue.includes("packages/system-core") && issue.includes("package.json")));
});

test("package.json 无法解析时返回问题而不是抛异常", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-exports-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const pkgDir = path.join(root, "packages", "contracts");
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), "{");

  const result = scanSourceWorkspaceExports(root);
  assert.ok(result.issues.some((issue) => issue.includes("packages/contracts") && issue.includes("无法解析")));
});
