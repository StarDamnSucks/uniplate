/**
 * @file 本地 GitHub 凭据与构建上下文卫生的契约单测
 *
 * `.envrc` 等本地文件不入库，但 Dockerfile 会 COPY 整个工作区；
 * 必须保证：
 *  1. GitHub 凭据走 gh keyring，仓库模板与文档不指导把 GH_TOKEN 写进 `.envrc`；
 *  2. `.dockerignore` 排除 `.envrc` 与本地工具目录（`.dsh-worktrees` / `.mnemon`）；
 *  3. 本地若存在 `.envrc`，必须仅属主可读写且不得包含明文令牌。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const ENVRC_EXAMPLE = path.join(ROOT, ".envrc.example");
const DOCKERIGNORE = path.join(ROOT, ".dockerignore");
const CONTRIBUTING = path.join(ROOT, "CONTRIBUTING.md");
const TOKEN_PATTERN =
  /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})\b/;

/** 读取 .dockerignore 的有效规则（去掉空行与注释）。 */
function dockerignorePatterns() {
  return fs
    .readFileSync(DOCKERIGNORE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

test(".dockerignore 排除 .envrc 与含本地笔记的工具目录", () => {
  const patterns = dockerignorePatterns();
  assert.ok(
    patterns.includes("**/.envrc*"),
    ".dockerignore 缺少 **/.envrc*；Dockerfile 的 COPY . . 会把本地 .envrc/.envrc.local 凭据带进构建上下文",
  );
  for (const dir of [".dsh-worktrees", ".mnemon"]) {
    assert.ok(
      patterns.some((pattern) => pattern.replace(/\/$/, "") === dir),
      `.dockerignore 缺少 ${dir}`,
    );
  }
});

test("CONTRIBUTING 要求 GitHub 凭据走 gh keyring，禁止写入 .envrc", () => {
  const doc = fs.readFileSync(CONTRIBUTING, "utf8");
  assert.match(doc, /gh auth login/, "文档必须说明用 gh auth login 登录");
  assert.match(doc, /keyring|钥匙串/i, "文档必须说明凭据保存在系统钥匙串");
  assert.match(
    doc,
    /(不要|不得|禁止)[^\n]*GH_TOKEN[^\n]*\.envrc|\.envrc[^\n]*(不要|不得|禁止)[^\n]*GH_TOKEN/,
    "文档必须明确禁止把 GH_TOKEN 写进 .envrc",
  );
  assert.match(doc, /chmod 600 \.envrc/, "文档必须要求收紧 .envrc 权限");
});

test(".envrc.example 只提供非敏感默认值", () => {
  assert.ok(fs.existsSync(ENVRC_EXAMPLE), ".envrc.example 不存在");
  const content = fs.readFileSync(ENVRC_EXAMPLE, "utf8");
  assert.match(
    content,
    /^export GH_REPO=StarDamnSucks\/uniplate$/m,
    "示例应给出非敏感的 GH_REPO 默认值",
  );
  const activeLines = content
    .split("\n")
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith("#"));
  assert.ok(activeLines.length > 0, "示例不能只有注释");
  for (const line of activeLines) {
    assert.doesNotMatch(
      line,
      /GH_TOKEN|TOKEN|PAT|SECRET|KEY/i,
      `示例不应导出凭据：${line}`,
    );
    assert.doesNotMatch(line, TOKEN_PATTERN);
  }
});

test(".gitignore 继续忽略 .envrc", () => {
  const ignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(ignore, /^\.envrc$/m, ".gitignore 必须保留 .envrc 忽略规则");
});

test("本地 .envrc 若存在必须 600 且不含明文令牌", (t) => {
  const envrc = path.join(ROOT, ".envrc");
  if (!fs.existsSync(envrc)) {
    t.skip(".envrc 是本地文件，CI 中不存在");
    return;
  }
  const mode = fs.statSync(envrc).mode & 0o777;
  assert.equal(
    mode & 0o077,
    0,
    `本地 .envrc 不得对同机其他用户可读，当前权限 ${mode.toString(8)}`,
  );
  const content = fs.readFileSync(envrc, "utf8");
  assert.doesNotMatch(content, TOKEN_PATTERN, "本地 .envrc 含明文 GitHub 令牌");
  assert.doesNotMatch(
    content,
    /^\s*(?:export\s+)?GH_TOKEN\s*=/m,
    "本地 .envrc 不得设置 GH_TOKEN，请改用 gh auth login",
  );
});
