/**
 * @file 导入边界规则的单测
 *
 * 目的：门禁本身不能失效。规则表、相对路径归一化、AST 解析、
 * 注释/字符串/JSX/正则误报都必须有正向样本。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  classifySpecifier,
  extractSpecifiers,
  scanRepo,
  scanSource,
} from "../lib/import-boundaries.mjs";
import { repoRoot } from "../lib/repo.mjs";

function classify(file, specifier, packageRoot, packageName) {
  return classifySpecifier({ file, specifier, packageRoot, packageName });
}

/** 建临时仓库树，返回根目录 */
function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "import-boundaries-"));
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

test("拦截 @uniplate/*/src 深路径", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-api/src/a.ts",
      "@uniplate/server-core/src/x",
      "/repo/apps/admin-api",
      "admin-api",
    ),
    "deep-import",
  );
});

test("拦截包内自引用", () => {
  assert.equal(
    classify(
      "/repo/packages/server-core/src/a.ts",
      "@uniplate/server-core",
      "/repo/packages/server-core",
      "@uniplate/server-core",
    ),
    "self-import",
  );
});

test("拦截包内自引用子路径", () => {
  assert.equal(
    classify(
      "/repo/packages/server-core/src/a.ts",
      "@uniplate/server-core/package.json",
      "/repo/packages/server-core",
      "@uniplate/server-core",
    ),
    "self-import",
  );
});

test("拦截相对路径跨包", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-api/test/a.ts",
      "../../../packages/system-core/src/auth/jwt-auth.guard",
      "/repo/apps/admin-api",
      "admin-api",
    ),
    "cross-package-relative",
  );
});

test("同包相对路径不报", () => {
  assert.equal(
    classify(
      "/repo/packages/system-core/src/user/a.ts",
      "../role/sys-role.service",
      "/repo/packages/system-core",
      "@uniplate/system-core",
    ),
    null,
  );
});

test("拦截 server-core 反向依赖 system-core", () => {
  assert.equal(
    classify(
      "/repo/packages/server-core/src/a.ts",
      "@uniplate/system-core",
      "/repo/packages/server-core",
      "@uniplate/server-core",
    ),
    "forbidden-direction",
  );
});

test("拦截反向依赖的包名子路径", () => {
  assert.equal(
    classify(
      "/repo/packages/server-core/src/a.ts",
      "@uniplate/database/prisma/seed",
      "/repo/packages/server-core",
      "@uniplate/server-core",
    ),
    "forbidden-direction",
  );
});

test("拦截 database 依赖 server-core", () => {
  assert.equal(
    classify(
      "/repo/packages/database/prisma/seed.ts",
      "@uniplate/server-core",
      "/repo/packages/database",
      "@uniplate/database",
    ),
    "forbidden-direction",
  );
});

test("拦截前端 import 后端包", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-web/src/a.ts",
      "@uniplate/server-core",
      "/repo/apps/admin-web",
      "admin-web",
    ),
    "frontend-backend-import",
  );
});

test("允许前端 import client-safe 契约入口", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-web/src/a.ts",
      "@uniplate/contracts/client",
      "/repo/apps/admin-web",
      "admin-web",
    ),
    null,
  );
});

test("拦截前端 import 契约根入口与 server-only 子路径", () => {
  for (const specifier of [
    "@uniplate/contracts",
    "@uniplate/contracts/server",
    "@uniplate/contracts/redis-keys",
    "@uniplate/contracts/client/internal",
  ]) {
    assert.equal(
      classify(
        "/repo/apps/admin-web/src/a.ts",
        specifier,
        "/repo/apps/admin-web",
        "admin-web",
      ),
      "frontend-contract-entry",
      specifier,
    );
  }
});

test("后端包仍可 import 契约根入口与 server-only 入口", () => {
  for (const specifier of [
    "@uniplate/contracts",
    "@uniplate/contracts/server",
    "@uniplate/contracts/client",
  ]) {
    assert.equal(
      classify(
        "/repo/packages/server-core/src/a.ts",
        specifier,
        "/repo/packages/server-core",
        "@uniplate/server-core",
      ),
      null,
      specifier,
    );
  }
});

test("拦截 packages 反向依赖 apps", () => {
  assert.equal(
    classify(
      "/repo/packages/system-core/src/a.ts",
      "admin-api",
      "/repo/packages/system-core",
      "@uniplate/system-core",
    ),
    "forbidden-direction",
  );
  assert.equal(
    classify(
      "/repo/packages/server-core/src/a.ts",
      "admin-web/config",
      "/repo/packages/server-core",
      "@uniplate/server-core",
    ),
    "forbidden-direction",
  );
});

test("拦截 @packages 死别名", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-api/src/a.ts",
      "@packages/server-core",
      "/repo/apps/admin-api",
      "admin-api",
    ),
    "legacy-packages-alias",
  );
});

test("拦截 @/ 别名里的 .. 穿透", () => {
  assert.equal(
    classify(
      "/repo/apps/admin-api/src/a.ts",
      "@/../../../packages/system-core/src/x",
      "/repo/apps/admin-api",
      "admin-api",
    ),
    "cross-package-relative",
  );
});

test("extractSpecifiers 识别 import/export/require/dynamic import", () => {
  const source = `
    import { a } from "@uniplate/server-core";
    import type { B } from "@uniplate/system-core";
    export { c } from "@uniplate/database";
    const d = require("@uniplate/system-core");
    const e = await import("@uniplate/server-core");
  `;
  assert.deepEqual(
    extractSpecifiers(source).map((item) => item.specifier),
    [
      "@uniplate/server-core",
      "@uniplate/system-core",
      "@uniplate/database",
      "@uniplate/system-core",
      "@uniplate/server-core",
    ],
  );
});

test("跨行 import 也能识别", () => {
  const source = `import {\n  a,\n  b,\n} from "@uniplate/server-core";`;
  assert.deepEqual(
    extractSpecifiers(source).map((item) => item.specifier),
    ["@uniplate/server-core"],
  );
});

test("模板字符串 import/require 也能识别", () => {
  const source =
    "const a = await import(`@uniplate/server-core`);\nconst b = require(`@uniplate/database`);";
  assert.deepEqual(
    extractSpecifiers(source).map((item) => item.specifier),
    ["@uniplate/server-core", "@uniplate/database"],
  );
});

test("import 类型节点也能识别", () => {
  const source = `type X = import("@uniplate/system-core").X;`;
  assert.deepEqual(
    extractSpecifiers(source).map((item) => item.specifier),
    ["@uniplate/system-core"],
  );
});

test("注释里的 import 不误报", () => {
  const source = `// import { a } from "@uniplate/server-core/src/x";\nconst s = "http://x";`;
  assert.deepEqual(extractSpecifiers(source), []);
});

test("普通字符串里的 import 不误报", () => {
  const source = `const msg = "import('@uniplate/server-core')";\nconst x = 1;`;
  assert.deepEqual(extractSpecifiers(source), []);
});

test("JSX 撇号与正则不干扰后续 import", () => {
  const source = `const el = <p>Don't</p>;\nconst re = /[/*]/;\nconst x = await import("@uniplate/system-core");`;
  assert.deepEqual(
    extractSpecifiers(source, "a.tsx").map((item) => item.specifier),
    ["@uniplate/system-core"],
  );
});

test("scanSource 返回行号与规则", () => {
  const violations = scanSource({
    file: "/repo/apps/admin-web/src/a.ts",
    source: `import { a } from "@uniplate/server-core";`,
    packageRoot: "/repo/apps/admin-web",
    packageName: "admin-web",
  });
  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 1);
  assert.equal(violations[0].rule, "frontend-backend-import");
  assert.ok(violations[0].reason);
});

test("scanRepo 汇总正向违规", () => {
  const root = makeRepo({
    "apps/admin-web/package.json": '{"name":"admin-web"}',
    "apps/admin-web/src/a.ts": 'import { x } from "@uniplate/server-core";',
    "packages/server-core/package.json": '{"name":"@uniplate/server-core"}',
    "packages/server-core/src/a.ts":
      'import { y } from "@uniplate/system-core/prisma";',
    "packages/system-core/package.json": '{"name":"@uniplate/system-core"}',
    "packages/system-core/src/a.ts": "export const x = 1;",
  });
  try {
    const violations = scanRepo(root);
    assert.deepEqual(violations.map((item) => item.rule).sort(), [
      "forbidden-direction",
      "frontend-backend-import",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scanRepo 在扫描面为空时 fail-closed", () => {
  const root = makeRepo({
    "apps/.keep": "",
    "packages/.keep": "",
  });
  try {
    assert.throws(() => scanRepo(root), /扫描面为空/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scanRepo 对缺少 package.json 的 app fail-closed", () => {
  const root = makeRepo({
    "apps/foo/src/a.ts":
      'import { x } from "../../../packages/system-core/src/x";',
    "packages/system-core/package.json": '{"name":"@uniplate/system-core"}',
    "packages/system-core/src/x.ts": "export const x = 1;",
  });
  try {
    assert.throws(() => scanRepo(root), /package\.json/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("从子目录执行 CLI 仍以仓库根扫描", () => {
  const result = spawnSync(
    process.execPath,
    ["../../scripts/check-import-boundaries.mjs"],
    {
      cwd: path.join(repoRoot(), "packages/database"),
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stderr);
});
