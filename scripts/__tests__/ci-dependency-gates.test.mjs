/**
 * @file 依赖漏洞门禁静态单测
 *
 * 守住 issue #247 的三条供应链防线：
 *  1. unit 作业在安装依赖后执行生产依赖高危审计；
 *  2. PR 的 dependency-review 作业按固定 SHA 使用 dependency-review-action，
 *     并对运行时与开发依赖的新增高危/严重漏洞失败；
 *  3. Dependabot 覆盖根 npm（pnpm lockfile）生态。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WORKFLOW = fs.readFileSync(
  path.join(ROOT, ".github", "workflows", "ci.yml"),
  "utf8",
);
const DEPENDABOT = fs.readFileSync(
  path.join(ROOT, ".github", "dependabot.yml"),
  "utf8",
);

/**
 * 取出工作流中某个作业的 YAML 片段
 *
 * @param {string} source - 工作流文件内容
 * @param {string} name - 作业名
 * @returns {string} 该作业的文本（不含后续作业）
 */
function getJob(source, name) {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `缺少 ${name} 作业`);
  let end = lines.findIndex(
    (line, index) =>
      index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line),
  );
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

test("unit 作业在安装依赖后执行生产依赖高危审计", () => {
  const unit = getJob(WORKFLOW, "unit");
  const install = unit.search(/run:\s*pnpm install --frozen-lockfile\s*$/m);
  const audit = unit.search(
    /run:\s*pnpm audit --prod --audit-level high\s*$/m,
  );
  assert.notEqual(install, -1, "unit 作业应先安装依赖");
  assert.notEqual(
    audit,
    -1,
    "unit 作业必须执行 pnpm audit --prod --audit-level high",
  );
  assert.ok(audit > install, "漏洞审计应放在安装依赖之后");
});

test("dependency-review 作业仅在 PR 上运行并阻断高危新增依赖", () => {
  const review = getJob(WORKFLOW, "dependency-review");
  assert.match(
    review,
    /if:\s*(?:\$\{\{\s*)?github\.event_name == 'pull_request'(?:\s*\}\})?\s*$/m,
    "dependency-review 只应在 pull_request 事件运行",
  );
  assert.match(
    review,
    /uses:\s*actions\/dependency-review-action@[0-9a-f]{40}\s+#\s*v\d+\.\d+\.\d+\s*$/m,
    "dependency-review-action 必须固定为 40 位 commit SHA 并保留版本注释",
  );
  assert.match(
    review,
    /fail-on-severity:\s*["']?high["']?\s*$/m,
    "应拦截 high 及以上严重级别的依赖漏洞",
  );
  const scopes = review.match(/fail-on-scopes:\s*["']?([^"'\n]+)/);
  assert.ok(scopes, "应显式声明 fail-on-scopes");
  const set = new Set(scopes[1].split(",").map((item) => item.trim()));
  assert.ok(set.has("runtime"), "应覆盖 runtime 依赖");
  assert.ok(set.has("development"), "应覆盖 development 依赖");
  assert.doesNotMatch(review, /warn-only:\s*true/i, "不能退化为只告警");
  assert.doesNotMatch(
    review,
    /continue-on-error:\s*true/i,
    "不能忽略该作业失败",
  );
});

test("Dependabot 覆盖根 npm 生态以升级 pnpm 依赖", () => {
  const entries = DEPENDABOT.split(/\n(?=\s*-\s+package-ecosystem:)/);
  const npm = entries.find(
    (entry) =>
      /package-ecosystem:\s*npm\b/.test(entry) &&
      /directory:\s*["']?\/["']?\s*(?:#.*)?$/m.test(entry),
  );
  assert.ok(npm, "Dependabot 缺少根目录 npm 生态");
  assert.match(
    npm,
    /schedule:\s*\n\s+interval:\s*(?:daily|weekly|monthly)\s*$/m,
    "根 npm 更新应配置有效调度",
  );
});
