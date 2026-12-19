/**
 * @file tsconfig 路径别名派生单测
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { loadTsconfigAliases } from "../lib/tsconfig-aliases.mjs";
import { repoRoot } from "../lib/repo.mjs";

const root = repoRoot();

test("admin-web 的 @ 与 @test 别名从 tsconfig 派生为绝对路径", () => {
  const aliases = loadTsconfigAliases(
    path.join(root, "apps/admin-web/tsconfig.json"),
  );

  assert.deepEqual(aliases, {
    "@": path.join(root, "apps/admin-web/src"),
    "@test": path.join(root, "apps/admin-web/test"),
  });
});

test("admin-api 的 @ 别名从 tsconfig 派生为绝对路径", () => {
  const aliases = loadTsconfigAliases(
    path.join(root, "apps/admin-api/tsconfig.json"),
  );

  assert.deepEqual(aliases, {
    "@": path.join(root, "apps/admin-api/src"),
  });
});

test("支持 URL 入参并从继承的配置读取 paths", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsconfig-aliases-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir);
  fs.writeFileSync(
    path.join(configDir, "base.json"),
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: { "~/*": ["./src/*"] },
      },
    }),
  );
  const configPath = path.join(dir, "tsconfig.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({ extends: "./config/base.json" }),
  );

  assert.deepEqual(loadTsconfigAliases(pathToFileURL(configPath)), {
    "~": path.join(configDir, "src"),
  });
});

test("tsconfig 未声明 paths 时返回空别名表", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsconfig-aliases-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, "tsconfig.json");
  fs.writeFileSync(configPath, JSON.stringify({ compilerOptions: {} }));

  assert.deepEqual(loadTsconfigAliases(configPath), {});
});
