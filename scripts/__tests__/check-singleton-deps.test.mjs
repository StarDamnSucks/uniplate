/**
 * @file DI 关键依赖单副本门禁的单测
 *
 * 目的：门禁本身不能失效。路径解析若把 `.pnpm/@nestjs+core@...` 目录名误当包名，
 * 或分组时把同副本的多个引用算成多副本，都会让检查恒绿/恒红。
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  SINGLETON_TARGETS,
  assertAllTargetsResolved,
  assertResolutionNotEmpty,
  findDuplicatePackages,
  packageRootFromResolvedPath,
} from "../../scripts/check-singleton-deps.mjs";

test("应从 pnpm realpath 反推出包根目录", () => {
  const resolved =
    "/repo/node_modules/.pnpm/@nestjs+core@11.2.8_@nestjs+common@11.2.8_hash/node_modules/@nestjs/core/dist/index.js";
  assert.equal(
    packageRootFromResolvedPath(resolved, "@nestjs/core"),
    "/repo/node_modules/.pnpm/@nestjs+core@11.2.8_@nestjs+common@11.2.8_hash/node_modules/@nestjs/core",
  );
});

test("非 pnpm 布局也应能识别", () => {
  const resolved = "/repo/node_modules/@nestjs/common/index.js";
  assert.equal(
    packageRootFromResolvedPath(resolved, "@nestjs/common"),
    "/repo/node_modules/@nestjs/common",
  );
});

test("路径里不含目标包时返回 null", () => {
  assert.equal(
    packageRootFromResolvedPath("/repo/node_modules/debug/src/index.js", "@nestjs/core"),
    null,
  );
});

test("同一物理路径的多个引用不算重复", () => {
  const root = path.join("/repo", "node_modules", "@nestjs", "core");
  assert.deepEqual(
    findDuplicatePackages([
      { name: "@nestjs/core", origin: "apps/admin-api", root },
      { name: "@nestjs/core", origin: "packages/system-core", root },
    ]),
    [],
  );
});

test("两个物理副本应被报告，并带上引用者", () => {
  const failures = findDuplicatePackages([
    { name: "@nestjs/core", origin: "apps/admin-api", root: "/repo/a/@nestjs/core" },
    { name: "@nestjs/core", origin: "packages/system-core", root: "/repo/b/@nestjs/core" },
  ]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].name, "@nestjs/core");
  assert.deepEqual(
    failures[0].roots.map((item) => item.origins),
    [["apps/admin-api"], ["packages/system-core"]],
  );
});

test("非目标包出现多副本不应误报", () => {
  assert.deepEqual(
    findDuplicatePackages([
      { name: "debug", origin: "a", root: "/repo/a/debug" },
      { name: "debug", origin: "b", root: "/repo/b/debug" },
    ]),
    [],
  );
});

test("目标清单应覆盖 Nest DI 链上的关键包", () => {
  for (const name of [
    "@nestjs/core",
    "@nestjs/common",
    "@nestjs/platform-express",
    "@nestjs/testing",
  ]) {
    assert.ok(SINGLETON_TARGETS.includes(name), `缺少 ${name}`);
  }
});

test("node_modules 存在但解析为 0 个依赖必须失败", () => {
  assert.throws(() => assertResolutionNotEmpty([], true), /node_modules/);
});

test("未安装依赖时允许跳过", () => {
  assert.doesNotThrow(() => assertResolutionNotEmpty([], false));
});

test("依赖已安装时 6 个关键包都必须解析到", () => {
  const entries = SINGLETON_TARGETS.map((name) => ({
    name,
    origin: "test",
    root: "/repo/node_modules",
  }));
  assert.doesNotThrow(() => assertAllTargetsResolved(entries, true));
  assert.throws(
    () => assertAllTargetsResolved(entries.slice(1), true),
    /未解析到/,
  );
});
