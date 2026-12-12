/**
 * @file 仓库路径与注释处理工具的单测
 *
 * 目的：门禁脚本不能依赖 `process.cwd()`，注释剥离也不能误伤字符串里的 `//`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { isMainModule, repoRoot, stripComments, walk } from "../lib/repo.mjs";

test("repoRoot 从 lib 目录上溯到仓库根", () => {
  assert.equal(repoRoot(), path.resolve(import.meta.dirname, "../.."));
});

test("stripComments 保留字符串里的 //", () => {
  const source =
    'const url = "http://x"; // comment\n/* block */\nconst s = "a//b";';
  assert.equal(stripComments(source).includes("http://x"), true);
  assert.equal(stripComments(source).includes("a//b"), true);
  assert.equal(stripComments(source).includes("comment"), false);
  assert.equal(stripComments(source).includes("block"), false);
});

test("stripComments 保留块注释的换行以维持行号", () => {
  const source = `/* a\n b\n c */\nimport x from "y";`;
  assert.equal(
    stripComments(source).split("\n").length,
    source.split("\n").length,
  );
});

test("isMainModule 能识别入口与调用方", () => {
  assert.equal(isMainModule(pathToFileURL(process.argv[1]).href), true);
  assert.equal(isMainModule("file:///definitely/not/this-module.mjs"), false);
});

test("walk 跳过 node_modules 并只收指定扩展名", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-walk-"));
  try {
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "x.mjs"), "");
    fs.writeFileSync(path.join(root, "a.mjs"), "");
    const files = walk(root, {
      skip: new Set(["node_modules"]),
      extensions: new Set([".mjs"]),
    });
    assert.deepEqual(files.map((file) => path.basename(file)), ["a.mjs"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
