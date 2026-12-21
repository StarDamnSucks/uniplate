#!/usr/bin/env node
/**
 * @file PR 标题与关联 issue 校验（#382）
 *
 * Conventional Commits 与中文描述只写在 `AGENTS.md` / `CONTRIBUTING.md` / PR 模板里，
 * 没有机器校验：合并提交保留 PR 标题，脏标题会直接进入 `main` 历史。本脚本在 CI 的
 * `pr-metadata` 作业中校验：
 * - PR 标题符合 `type(scope): 描述`，type 在白名单内，scope 存在时只能是小写 slug；
 * - 描述使用中文（机器人账号开的 PR 除外，Dependabot 等生成的标题是英文）；
 * - 标题不超过 100 个字符；
 * - `feat/`、`fix/` 分支的 PR 描述包含 GitHub 关闭关键字与 issue 编号（如 `Closes #123`）。
 *
 * 这里选择只校验 PR 标题而不是逐条 commitlint：进入 `main` 的历史由 PR 标题（合并提交）
 * 或 PR 标题 + 描述（squash）决定，而逐条校验会误伤 merge / rebase 生成的非规范提交，
 * 成本更高、噪音更大。
 *
 * 本地用法：
 *
 *   node scripts/check-pr-metadata.mjs \
 *     --title 'fix(auth): 修复刷新令牌并发失效' \
 *     --body 'Closes #123' --branch fix/123-refresh-token
 */
import fs from "node:fs";

import { isMainModule } from "./lib/repo.mjs";

/** 允许的 Conventional Commits type，与 CONTRIBUTING.md 的分支前缀对应 */
export const ALLOWED_TYPES = [
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
];

/** 标题最大长度（与 commitlint 默认的 header-max-length 一致） */
export const MAX_TITLE_LENGTH = 100;

/** `type(scope)!: 描述`，scope 与 breaking 标记可选 */
const TITLE_PATTERN =
  /^(?<type>[a-z]+)(?:\((?<scope>[^()\s]+)\))?(?<breaking>!)?: (?<description>.+)$/u;

/** scope 只允许小写 slug，避免出现 `Fix(Auth)` 这类大小写混排 */
const SCOPE_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;

/** GitHub 认可的关闭关键字（close / fix / resolve 的变体），命中即合并后关闭 issue */
const CLOSING_PATTERN =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#(\d+)\b/giu;

/** 汉字（任意 Han script 字符），用于判断描述是否为中文 */
const HAN_PATTERN = /\p{Script=Han}/u;

/** 必须关联 issue 的分支前缀 */
const ISSUE_REQUIRED_BRANCH_TYPES = new Set(["feat", "fix"]);

/**
 * 判断 PR 是否由机器人账号创建
 *
 * 机器人生成的标题是英文（如 `chore(deps): bump pnpm from 11.7.0 to 11.8.0`），
 * 强制中文只会让依赖更新 PR 永久变红。
 *
 * @param {string} authorType - GitHub 的 `user.type`（`User` / `Bot` / `Organization`）
 * @returns {boolean} 是否机器人
 */
export function isBotAuthor(authorType) {
  return String(authorType ?? "").toLowerCase() === "bot";
}

/**
 * 校验一个 PR 的标题与关联 issue
 *
 * @param {{ title?: string, body?: string, headRef?: string, authorType?: string }} input - PR 元数据
 * @returns {string[]} 违规说明；空数组表示通过
 */
export function validatePullRequest(input = {}) {
  const errors = [];
  const title = String(input.title ?? "").trim();
  const body = String(input.body ?? "");
  const headRef = String(input.headRef ?? "").trim();

  if (title === "") {
    errors.push("PR 标题为空。");
  } else {
    if ([...title].length > MAX_TITLE_LENGTH) {
      errors.push(
        `PR 标题过长（${[...title].length} 个字符），上限 ${MAX_TITLE_LENGTH}。`,
      );
    }

    const match = TITLE_PATTERN.exec(title);
    if (!match) {
      errors.push(
        `PR 标题不符合 Conventional Commits：「${title}」。` +
          "期望形如 fix(auth): 修复刷新令牌并发失效",
      );
    } else {
      const { type, scope, description } = match.groups;
      if (!ALLOWED_TYPES.includes(type)) {
        errors.push(
          `PR 标题的 type「${type}」不在允许列表：${ALLOWED_TYPES.join(", ")}。`,
        );
      }
      if (scope !== undefined && !SCOPE_PATTERN.test(scope)) {
        errors.push(
          `PR 标题的 scope「${scope}」必须是小写 slug（字母、数字、.、_、/、-）。`,
        );
      }
      if (!isBotAuthor(input.authorType) && !HAN_PATTERN.test(description)) {
        errors.push(
          "PR 标题描述必须使用中文（机器人账号开的 PR 除外）。",
        );
      }
    }
  }

  const branchType = headRef.split("/")[0].toLowerCase();
  if (ISSUE_REQUIRED_BRANCH_TYPES.has(branchType)) {
    const issueNumbers = [...body.matchAll(CLOSING_PATTERN)].map(
      (match) => match[1],
    );
    if (issueNumbers.length === 0) {
      errors.push(
        `分支「${headRef}」属于 ${branchType}，PR 描述必须包含关闭关键字的 issue 引用` +
          "（如 Closes #123，也接受 Fixes / Resolves）。",
      );
    }
  }

  return errors;
}

/**
 * 解析 `--key value` 形式的命令行参数
 *
 * @param {string[]} argv - 不含 node 与脚本名的参数
 * @returns {Record<string, string>} 参数表
 */
export function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      throw new Error(`未知参数：${arg}`);
    }
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`参数 --${key} 缺少值`);
    }
    args[key] = value;
    index += 1;
  }
  return args;
}

/**
 * 从 GitHub 事件 payload 读取 PR 元数据
 *
 * @param {NodeJS.ProcessEnv} env - 进程环境变量
 * @returns {{ title: string, body: string, headRef: string, authorType: string } | null | undefined}
 *   PR 元数据；`null` 表示事件不是 PR；`undefined` 表示没有事件文件
 */
function pullRequestFromEvent(env) {
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) return undefined;

  const payload = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const pullRequest = payload.pull_request;
  if (!pullRequest) return null;

  return {
    title: pullRequest.title ?? "",
    body: pullRequest.body ?? "",
    headRef: pullRequest.head?.ref ?? "",
    authorType: pullRequest.user?.type ?? "",
  };
}

/**
 * 汇总 PR 元数据来源：命令行 > 环境变量 > GitHub 事件 payload
 *
 * @param {NodeJS.ProcessEnv} [env] - 进程环境变量
 * @param {string[]} [argv] - 命令行参数
 * @returns {{ pr: { title: string, body: string, headRef: string, authorType: string } | null, reason?: string, usage?: boolean }}
 *   解析结果；`pr` 为 null 时 `reason` 说明跳过或用法错误
 */
export function resolveContext(env = process.env, argv = []) {
  const args = parseArgs(argv);
  const fromEvent = pullRequestFromEvent(env);

  // 明确非 PR 事件（push 到 main）且没有手动传参时直接跳过。
  if (fromEvent === null && !args.title && !env.PR_TITLE) {
    return {
      pr: null,
      reason: "当前事件不是 pull_request，跳过 PR 元数据校验。",
    };
  }

  const pr = {
    title: args.title ?? env.PR_TITLE ?? fromEvent?.title ?? "",
    body: args.body ?? env.PR_BODY ?? fromEvent?.body ?? "",
    headRef: args.branch ?? env.PR_HEAD_REF ?? fromEvent?.headRef ?? "",
    authorType:
      args["author-type"] ?? env.PR_AUTHOR_TYPE ?? fromEvent?.authorType ?? "",
  };

  if (pr.title.trim() === "") {
    return {
      pr: null,
      reason: "缺少 PR 标题：请传 --title 或设置 PR_TITLE。",
      usage: true,
    };
  }

  return { pr };
}

/**
 * 脚本入口
 *
 * @returns {number} 退出码：0 通过/跳过，1 校验失败，2 用法错误
 */
function main() {
  const resolved = resolveContext(process.env, process.argv.slice(2));

  if (!resolved.pr) {
    if (resolved.usage) {
      console.error(`[pr-metadata] ${resolved.reason}`);
      return 2;
    }
    console.log(`[pr-metadata] ${resolved.reason}`);
    return 0;
  }

  const errors = validatePullRequest(resolved.pr);
  if (errors.length === 0) {
    console.log(`[pr-metadata] ✔ PR 标题与关联 issue 校验通过：${resolved.pr.title}`);
    return 0;
  }

  console.error(`[pr-metadata] ✖ PR 元数据校验失败（${errors.length} 项）：`);
  for (const error of errors) {
    console.error(`  - ${error}`);
  }
  console.error(
    "[pr-metadata] 规范见 CONTRIBUTING.md 的「提交规范」与「PR 检查清单」。",
  );
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
