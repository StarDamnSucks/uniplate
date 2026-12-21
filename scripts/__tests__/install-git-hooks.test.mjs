/**
 * @file Git 钩子自动安装脚本的单测
 *
 * 用临时 git 仓库验证：只在仓库内执行、已有配置不覆盖、重复执行幂等。
 * 每个用例隔离 HOME 与 git 全局配置，避免受开发机自身设置影响。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts", "install-git-hooks.mjs");

/**
 * 创建隔离的临时目录与 git 环境
 *
 * @returns {{ dir: string, env: NodeJS.ProcessEnv }} 目录与隔离后的环境变量
 */
function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-git-hooks-"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  return { dir, env };
}

/**
 * 执行 git 并断言成功
 *
 * @param {string} cwd - 工作目录
 * @param {string[]} args - git 参数
 * @param {NodeJS.ProcessEnv} env - 隔离后的环境变量
 * @returns {string} 去除首尾空白的标准输出
 */
function runGit(cwd, args, env) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/**
 * 运行钩子安装脚本
 *
 * @param {string} cwd - 工作目录
 * @param {NodeJS.ProcessEnv} env - 隔离后的环境变量
 * @returns {import("node:child_process").SpawnSyncReturns<string>} 执行结果
 */
function runScript(cwd, env) {
  return spawnSync(process.execPath, [SCRIPT], { cwd, env, encoding: "utf8" });
}

/**
 * 在指定目录初始化 git 仓库
 *
 * @param {string} dir - 仓库目录
 * @param {NodeJS.ProcessEnv} env - 隔离后的环境变量
 */
function initRepo(dir, env) {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ["init", "-q"], env);
}

test("非 Git 目录静默跳过", () => {
  const { dir, env } = makeSandbox();
  try {
    const plain = path.join(dir, "plain");
    fs.mkdirSync(plain);
    const result = runScript(plain, env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("新克隆执行后 core.hooksPath 指向 .githooks", () => {
  const { dir, env } = makeSandbox();
  try {
    const repo = path.join(dir, "repo");
    initRepo(repo, env);
    const result = runScript(repo, env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /已启用 Git 钩子/);
    assert.equal(
      runGit(repo, ["config", "--get", "core.hooksPath"], env),
      ".githooks",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("已有 core.hooksPath 时保留用户配置", () => {
  const { dir, env } = makeSandbox();
  try {
    const repo = path.join(dir, "repo");
    initRepo(repo, env);
    runGit(repo, ["config", "core.hooksPath", ".husky"], env);
    const result = runScript(repo, env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /保留现有配置/);
    assert.match(result.stdout, /\.husky/);
    assert.equal(
      runGit(repo, ["config", "--get", "core.hooksPath"], env),
      ".husky",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("已启用时重复执行保持幂等且不再输出", () => {
  const { dir, env } = makeSandbox();
  try {
    const repo = path.join(dir, "repo");
    initRepo(repo, env);
    runGit(repo, ["config", "core.hooksPath", ".githooks"], env);
    const result = runScript(repo, env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(
      runGit(repo, ["config", "--get", "core.hooksPath"], env),
      ".githooks",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("全局 core.hooksPath 同样不被覆盖", () => {
  const { dir, env } = makeSandbox();
  try {
    fs.writeFileSync(
      /** @type {string} */ (env.GIT_CONFIG_GLOBAL),
      "[core]\n\thooksPath = /global/hooks\n",
    );
    const repo = path.join(dir, "repo");
    initRepo(repo, env);
    const result = runScript(repo, env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\/global\/hooks/);
    const local = spawnSync(
      "git",
      ["config", "--local", "--get", "core.hooksPath"],
      { cwd: repo, env, encoding: "utf8" },
    );
    assert.equal(local.status, 1, "不应写入本地配置");
    assert.equal(
      runGit(repo, ["config", "--get", "core.hooksPath"], env),
      "/global/hooks",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("根 package.json 的 prepare 指向钩子安装脚本", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
  );
  assert.equal(pkg.scripts.prepare, "node scripts/install-git-hooks.mjs");
  assert.ok(fs.existsSync(SCRIPT), "prepare 引用的脚本必须存在");
});
