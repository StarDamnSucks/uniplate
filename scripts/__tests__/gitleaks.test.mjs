/**
 * @file 密钥扫描门禁的静态与行为单测
 *
 * 守住三条容易静默退化的约定：
 *  1. pre-commit 在未安装 gitleaks 时必须 fail-closed（非 0 退出），不能跳过。
 *  2. pre-commit 把扫描参数正确传给 gitleaks，且 gitleaks 失败时提交失败。
 *  3. CI 的 unit 必需作业必须执行按 40 位 SHA 固定的 gitleaks action，并拉全历史。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HOOK = path.join(ROOT, ".githooks", "pre-commit");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");
const BASH = fs.existsSync("/bin/bash") ? "/bin/bash" : "bash";

function makeGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitleaks-hook-"));
  const result = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return dir;
}

function fakeGitleaks(dir, exitCode) {
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const logFile = path.join(dir, "gitleaks-args.log");
  const bin = path.join(binDir, "gitleaks");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${logFile}"\nexit ${exitCode}\n`,
    { mode: 0o755 },
  );
  return { binDir, logFile };
}

function runHook(cwd, envPath) {
  return spawnSync(BASH, [HOOK], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: envPath },
  });
}

test("pre-commit 未安装 gitleaks 时 fail-closed 阻止提交", () => {
  const repo = makeGitRepo();
  try {
    const emptyBin = path.join(repo, "empty-bin");
    fs.mkdirSync(emptyBin);
    const result = runHook(repo, emptyBin);
    assert.notEqual(result.status, 0, "缺少 gitleaks 时钩子必须失败");
    assert.match(result.stderr, /未安装 gitleaks/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("pre-commit 缺失 gitleaks 时打印可复制的安装命令", () => {
  const repo = makeGitRepo();
  try {
    const emptyBin = path.join(repo, "empty-bin");
    fs.mkdirSync(emptyBin);
    const result = runHook(repo, emptyBin);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /brew install gitleaks/);
    assert.match(
      result.stderr,
      /go install github\.com\/gitleaks\/gitleaks\/v8@latest/,
    );
    assert.match(
      result.stderr,
      /https:\/\/github\.com\/gitleaks\/gitleaks#installing/,
    );
    assert.match(result.stderr, /--no-verify/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("pre-commit 调用 gitleaks 扫描暂存区", () => {
  const repo = makeGitRepo();
  try {
    const { binDir, logFile } = fakeGitleaks(repo, 0);
    const result = runHook(repo, `${binDir}:/usr/bin:/bin`);
    assert.equal(result.status, 0, result.stderr);
    const args = fs.readFileSync(logFile, "utf8").trim().split("\n");
    assert.deepEqual(args.slice(0, 2), ["git", "--pre-commit"]);
    assert.ok(args.includes("--staged"));
    assert.ok(args.includes("--redact"));
    assert.equal(
      args[args.indexOf("--config") + 1],
      // macOS 的 /var 是指向 /private/var 的符号链接，git 返回的是真实路径。
      path.join(fs.realpathSync(repo), ".gitleaks.toml"),
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("gitleaks 命中密钥时 pre-commit 失败", () => {
  const repo = makeGitRepo();
  try {
    const { binDir } = fakeGitleaks(repo, 1);
    const result = runHook(repo, `${binDir}:/usr/bin:/bin`);
    assert.equal(result.status, 1);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("pre-commit 脚本通过 bash 语法检查", () => {
  const result = spawnSync(BASH, ["-n", HOOK], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("CI 在必需的 unit 作业中运行固定 SHA 的 gitleaks 扫描", () => {
  const workflow = fs.readFileSync(WORKFLOW, "utf8");
  const unitStart = workflow.indexOf("\n  unit:");
  const e2eStart = workflow.indexOf("\n  e2e:");
  assert.ok(unitStart !== -1 && e2eStart > unitStart, "应能解析 unit 作业");
  const unitJob = workflow.slice(unitStart, e2eStart);
  assert.match(
    unitJob,
    /uses:\s*gitleaks\/gitleaks-action@[0-9a-f]{40}\b/,
    "gitleaks action 必须按 40 位 commit SHA 固定",
  );
  assert.match(unitJob, /fetch-depth:\s*0/, "需要完整 git 历史");
  assert.match(unitJob, /GITLEAKS_CONFIG:\s*\.gitleaks\.toml/);
  assert.match(unitJob, /GITLEAKS_VERSION:\s*"?\d+\.\d+\.\d+"?/);
});

test("CONTRIBUTING 说明 fail-closed 与 CI 拦截", () => {
  const doc = fs.readFileSync(path.join(ROOT, "CONTRIBUTING.md"), "utf8");
  assert.match(doc, /fail-closed/);
  assert.match(doc, /未安装 gitleaks/);
  assert.match(doc, /--no-verify/);
  assert.match(doc, /gitleaks-action|unit/);
  assert.match(doc, /prepare/);
  assert.match(doc, /core\.hooksPath/);
});
