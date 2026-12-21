/**
 * @file 一键开发入口脚本的单测
 *
 * `pnpm setup` 会改本机 .env 并启动容器，所以只测纯函数：
 * 缺失文件才创建、只补空值、生产环境不 seed。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ENV_FILES,
  ensureEnvFile,
  ensureRootEnvDefaults,
  parseEnv,
  shouldSeed,
} from "../dev-setup.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

/**
 * 在临时目录中执行断言，结束后清理
 *
 * @param {(root: string) => void} fn - 断言函数
 */
function withTempRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dev-setup-"));
  try {
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("parseEnv 忽略注释与空行并保留空值和等号", () => {
  const entries = parseEnv("# 注释\nA=1\n\nB=\nC=a=b\n");
  assert.equal(entries.get("A"), "1");
  assert.equal(entries.get("B"), "");
  assert.equal(entries.get("C"), "a=b");
  assert.equal(entries.has("# 注释"), false);
});

test("ENV_FILES 覆盖文档里的三个 env 且都有示例文件", () => {
  for (const relativePath of [
    ".env",
    "apps/admin-api/.env",
    "packages/database/.env",
  ]) {
    assert.ok(ENV_FILES.includes(relativePath), `缺少 ${relativePath}`);
  }
  for (const relativePath of ENV_FILES) {
    assert.ok(
      fs.existsSync(path.join(ROOT, `${relativePath}.example`)),
      `${relativePath}.example 不存在`,
    );
  }
});

test("ensureEnvFile 只创建缺失文件，并以 0600 权限写入", () =>
  withTempRoot((root) => {
    fs.writeFileSync(path.join(root, ".env.example"), "A=1\n");
    assert.equal(ensureEnvFile(root, ".env"), true);
    assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "A=1\n");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(path.join(root, ".env")).mode & 0o777, 0o600);
    }

    fs.writeFileSync(path.join(root, ".env"), "A=2\n");
    assert.equal(ensureEnvFile(root, ".env"), false);
    assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "A=2\n");
  }));

test("ensureEnvFile 在示例缺失时报出具体文件", () =>
  withTempRoot((root) => {
    assert.throws(() => ensureEnvFile(root, ".env"), /\.env\.example/);
  }));

test("ensureRootEnvDefaults 只补空值并保留已有配置", () =>
  withTempRoot((root) => {
    fs.writeFileSync(
      path.join(root, ".env"),
      "PGADMIN_DEFAULT_EMAIL=\nPGADMIN_DEFAULT_PASSWORD=keep-me\nOTHER=1\n",
    );
    assert.deepEqual(ensureRootEnvDefaults(root), ["PGADMIN_DEFAULT_EMAIL"]);
    const content = fs.readFileSync(path.join(root, ".env"), "utf8");
    assert.match(content, /^PGADMIN_DEFAULT_EMAIL=admin@example\.com$/m);
    assert.match(content, /^PGADMIN_DEFAULT_PASSWORD=keep-me$/m);
    assert.match(content, /^OTHER=1$/m);
  }));

test("ensureRootEnvDefaults 为空口令生成随机值且可重复执行", () =>
  withTempRoot((root) => {
    fs.writeFileSync(
      path.join(root, ".env"),
      "PGADMIN_DEFAULT_EMAIL=admin@example.com\nPGADMIN_DEFAULT_PASSWORD=\n",
    );
    assert.deepEqual(ensureRootEnvDefaults(root), ["PGADMIN_DEFAULT_PASSWORD"]);
    const entries = parseEnv(fs.readFileSync(path.join(root, ".env"), "utf8"));
    assert.match(entries.get("PGADMIN_DEFAULT_PASSWORD"), /^[0-9a-f]{24}$/);
    assert.deepEqual(ensureRootEnvDefaults(root), []);
  }));

test("shouldSeed 只在非生产环境返回 true", () => {
  assert.equal(shouldSeed("development"), true);
  assert.equal(shouldSeed("test"), true);
  assert.equal(shouldSeed(undefined), true);
  assert.equal(shouldSeed("production"), false);
});
