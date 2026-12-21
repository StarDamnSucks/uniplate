/**
 * @file PR 标题与关联 issue 校验单测
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ALLOWED_TYPES,
  MAX_TITLE_LENGTH,
  parseArgs,
  resolveContext,
  validatePullRequest,
} from "../check-pr-metadata.mjs";

const SCRIPT = fileURLToPath(new URL("../check-pr-metadata.mjs", import.meta.url));

/** 去掉 CI 注入的 PR 上下文，保证命令行用例不受运行环境影响 */
const CLEAN_ENV = { ...process.env };
for (const key of [
  "GITHUB_EVENT_PATH",
  "PR_TITLE",
  "PR_BODY",
  "PR_HEAD_REF",
  "PR_AUTHOR_TYPE",
]) {
  delete CLEAN_ENV[key];
}

/**
 * 以子进程方式运行脚本
 *
 * @param {string[]} args - 命令行参数
 * @returns {{ code: number, stdout: string, stderr: string }} 退出码与输出
 */
function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: CLEAN_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      code: error.status ?? 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

/**
 * 写一个临时的 GitHub 事件 payload 文件
 *
 * @param {object} payload - 事件 JSON
 * @returns {string} 文件路径
 */
function writeEvent(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-metadata-"));
  const file = path.join(dir, "event.json");
  fs.writeFileSync(file, JSON.stringify(payload));
  return file;
}

test("合规标题与 Closes 引用通过", () => {
  assert.deepEqual(
    validatePullRequest({
      title: "fix(auth): 修复刷新令牌并发失效",
      body: "Closes #123",
      headRef: "fix/123-refresh-token",
      authorType: "User",
    }),
    [],
  );
});

test("非 Conventional 标题失败", () => {
  const errors = validatePullRequest({ title: "修改了几个文件" });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /不符合 Conventional Commits/);
});

test("未知 type 失败", () => {
  const errors = validatePullRequest({ title: "wip(core): 临时提交" });
  assert.ok(errors.some((error) => /type「wip」不在允许列表/.test(error)));
  assert.deepEqual(ALLOWED_TYPES.includes("wip"), false);
});

test("scope 必须是小写 slug", () => {
  const errors = validatePullRequest({ title: "fix(Auth): 修复登录" });
  assert.ok(errors.some((error) => /scope「Auth」必须是小写 slug/.test(error)));
});

test("人类作者必须写中文描述", () => {
  const errors = validatePullRequest({
    title: "fix(auth): fix token refresh race",
    authorType: "User",
  });
  assert.ok(errors.some((error) => /必须使用中文/.test(error)));
});

test("机器人作者的英文描述被豁免", () => {
  assert.deepEqual(
    validatePullRequest({
      title: "chore(deps-dev): bump @types/react from 19.2.17 to 19.3.4",
      authorType: "Bot",
    }),
    [],
  );
});

test("标题超过长度上限失败", () => {
  const title = `fix(core): 中文${"超".repeat(MAX_TITLE_LENGTH)}`;
  const errors = validatePullRequest({ title });
  assert.ok(errors.some((error) => /标题过长/.test(error)));
});

test("feat/fix 分支必须关联 issue，Fixes 同样被接受", () => {
  assert.ok(
    validatePullRequest({
      title: "feat(api): 新增批量禁用接口",
      headRef: "feat/456-batch-disable",
    }).some((error) => /必须包含关闭关键字/.test(error)),
  );

  assert.deepEqual(
    validatePullRequest({
      title: "feat(api): 新增批量禁用接口",
      body: "Fixes #456",
      headRef: "feat/456-batch-disable",
    }),
    [],
  );
});

test("chore/docs 分支不强制关联 issue", () => {
  assert.deepEqual(
    validatePullRequest({
      title: "docs: 同步 CI 作业说明",
      headRef: "docs/388-ci-jobs",
    }),
    [],
  );
});

test("resolveContext 读取事件 payload 中的 PR 元数据", () => {
  const eventPath = writeEvent({
    pull_request: {
      title: "chore(ci): 强制 PR 标题规范",
      body: "Closes #382",
      head: { ref: "chore/382-pr-metadata" },
      user: { type: "User" },
    },
  });

  assert.deepEqual(resolveContext({ GITHUB_EVENT_PATH: eventPath }, []), {
    pr: {
      title: "chore(ci): 强制 PR 标题规范",
      body: "Closes #382",
      headRef: "chore/382-pr-metadata",
      authorType: "User",
    },
  });
});

test("resolveContext 在非 PR 事件上跳过", () => {
  const eventPath = writeEvent({ ref: "refs/heads/main" });
  assert.deepEqual(resolveContext({ GITHUB_EVENT_PATH: eventPath }, []), {
    pr: null,
    reason: "当前事件不是 pull_request，跳过 PR 元数据校验。",
  });
});

test("resolveContext 命令行参数覆盖环境变量", () => {
  const { pr } = resolveContext(
    { PR_TITLE: "chore: 旧标题", PR_HEAD_REF: "chore/x" },
    ["--title", "fix(core): 新标题", "--branch", "fix/9-new"],
  );
  assert.equal(pr?.title, "fix(core): 新标题");
  assert.equal(pr?.headRef, "fix/9-new");
});

test("parseArgs 拒绝未知参数与缺值", () => {
  assert.throws(() => parseArgs(["title"]), /未知参数/);
  assert.throws(() => parseArgs(["--title"]), /缺少值/);
});

test("命令行入口：合规返回 0，不合规返回 1，缺标题返回 2", () => {
  const ok = runCli([
    "--title",
    "fix(auth): 修复刷新令牌并发失效",
    "--body",
    "Closes #123",
    "--branch",
    "fix/123-refresh-token",
  ]);
  assert.equal(ok.code, 0);

  const bad = runCli(["--title", "修改了几个文件"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /不符合 Conventional Commits/);

  const usage = runCli([]);
  assert.equal(usage.code, 2);
  assert.match(usage.stderr, /缺少 PR 标题/);
});
