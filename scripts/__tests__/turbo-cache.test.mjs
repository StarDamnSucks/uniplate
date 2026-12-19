/**
 * @file Turborepo 缓存输入与 CI 缓存复用回归测试
 *
 * 守住 issue #300 的三条缓存契约：
 * 1. build 任务不再把测试文件与测试配置计入输入；
 * 2. 根 ESLint 配置进入 globalDependencies，修改后 lint 哈希失效；
 * 3. unit 作业用 actions/cache 持久化 .turbo/cache，供后续 CI 运行复用。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TURBO = path.join(ROOT, "node_modules", ".bin", "turbo");
const WORKFLOW_PATH = path.join(ROOT, ".github", "workflows", "ci.yml");
const ESLINT_CONFIG_PATH = path.join(ROOT, "eslint.config.mjs");

/** 测试文件与测试配置的路径特征 */
const TEST_INPUT_RE =
  /(?:^|\/)(?:test|__tests__)\/|\.test\.|\.spec\.|\.controller-spec\.|(?:^|\/)vitest[^/]*\.config\.|vitest\.setup\.|tsconfig\.spec\.json/;

/**
 * 运行 Turbo dry-run 并解析 JSON
 *
 * @param {string[]} args - turbo 子命令与参数
 * @returns {object} Turbo dry-run 结果
 */
function runDry(args) {
  const result = spawnSync(TURBO, args, {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `turbo 失败（${result.status}）：\n${result.stderr}\n${result.stdout}`,
  );
  try {
    return JSON.parse(result.stdout);
  } catch {
    assert.fail(`turbo 输出不是合法 JSON：\n${result.stdout}`);
  }
}

/**
 * 校验 build 任务输入不含测试文件且保留生产源码
 */
test("build 输入排除测试文件与测试配置，同时保留生产源码", () => {
  const payload = runDry([
    "run",
    "build",
    "--dry=json",
    "--output-logs=none",
  ]);
  const buildTasks = payload.tasks.filter((task) =>
    task.taskId.endsWith("#build"),
  );
  assert.ok(buildTasks.length >= 6, "应包含全部 workspace 的 build 任务");

  for (const task of buildTasks) {
    const inputs = Object.keys(task.inputs ?? {});
    assert.ok(inputs.length > 0, `${task.taskId} 的输入不应为空`);
    const testInputs = inputs.filter((file) => TEST_INPUT_RE.test(file));
    assert.deepEqual(
      testInputs,
      [],
      `${task.taskId} 的 build 输入仍包含测试文件：${testInputs.join(", ")}`,
    );
  }

  const inputsOf = (taskId) => {
    const task = payload.tasks.find((item) => item.taskId === taskId);
    assert.ok(task, `dry-run 结果缺少 ${taskId}`);
    return Object.keys(task.inputs ?? {});
  };

  const apiInputs = inputsOf("admin-api#build");
  assert.ok(apiInputs.includes("src/main.ts"), "admin-api 构建入口必须保留");
  assert.ok(apiInputs.includes("build.mjs"), "admin-api 构建脚本必须保留");

  const webInputs = inputsOf("admin-web#build");
  assert.ok(webInputs.includes("src/main.tsx"), "admin-web 构建入口必须保留");

  const serverCoreInputs = inputsOf("@uniplate/server-core#build");
  assert.ok(
    serverCoreInputs.includes("src/common/utils/pagination.ts"),
    "server-core 生产源码必须保留",
  );
});

/**
 * 校验根 ESLint 配置是全局输入且内容变化会使 lint 哈希失效
 */
test("修改 eslint.config.mjs 会让所有 lint 任务哈希失效", () => {
  const lintHashes = () => {
    const payload = runDry([
      "run",
      "lint",
      "--dry=json",
      "--output-logs=none",
    ]);
    assert.ok(
      "eslint.config.mjs" in payload.globalCacheInputs.files,
      "eslint.config.mjs 必须作为全局依赖参与缓存哈希",
    );
    return Object.fromEntries(
      payload.tasks.map((task) => [task.taskId, task.hash]),
    );
  };

  const before = lintHashes();
  assert.ok(
    Object.keys(before).some((taskId) => taskId.endsWith("#lint")),
    "dry-run 结果缺少 lint 任务",
  );

  const original = fs.readFileSync(ESLINT_CONFIG_PATH);
  const writeAtomically = (content) => {
    const tempPath = path.join(
      ROOT,
      `.eslint.config.cache-test-${process.pid}.mjs`,
    );
    fs.writeFileSync(tempPath, content);
    fs.renameSync(tempPath, ESLINT_CONFIG_PATH);
  };

  try {
    writeAtomically(
      `${original.toString("utf8")}\n// turbo lint 缓存失效回归测试\n`,
    );
    const changed = lintHashes();
    for (const [taskId, hash] of Object.entries(before)) {
      assert.notEqual(
        changed[taskId],
        hash,
        `修改 eslint.config.mjs 后 ${taskId} 的哈希不应保持不变`,
      );
    }
  } finally {
    writeAtomically(original);
  }

  assert.deepEqual(
    lintHashes(),
    before,
    "恢复 eslint.config.mjs 后 lint 哈希应回到原值",
  );
});

/**
 * 取出工作流中某个作业的 YAML 文本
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
    (line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line),
  );
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

/**
 * 校验 unit 作业持久化 Turbo 本地缓存并在 lint/build 前恢复
 */
test("CI unit 作业缓存 .turbo/cache 并先恢复再执行缓存任务", () => {
  const unit = getJob(fs.readFileSync(WORKFLOW_PATH, "utf8"), "unit");
  const cacheStep = unit.search(/uses:\s*actions\/cache@[0-9a-f]{40}\s+#/);
  assert.notEqual(cacheStep, -1, "unit 作业应使用固定 SHA 的 actions/cache");
  assert.match(unit, /path:\s*\.turbo\/cache\b/, "缓存路径应为 .turbo/cache");
  assert.match(
    unit,
    /key:\s*turbo-.*\$\{\{\s*github\.sha\s*\}\}/,
    "缓存 key 应按提交区分",
  );
  assert.match(
    unit,
    /restore-keys:\s*\|\s*\n\s+turbo-.*-\s*$/m,
    "应配置 restore-keys 复用此前运行的缓存",
  );

  const lintStep = unit.search(/run:\s*pnpm lint\s*$/m);
  const buildStep = unit.search(/run:\s*pnpm build\s*$/m);
  assert.notEqual(lintStep, -1, "unit 作业应执行 pnpm lint");
  assert.notEqual(buildStep, -1, "unit 作业应执行 pnpm build");
  assert.ok(cacheStep < lintStep, "缓存步骤应在 pnpm lint 之前恢复");
  assert.ok(cacheStep < buildStep, "缓存步骤应在 pnpm build 之前恢复");
  assert.doesNotMatch(
    unit,
    /TURBO_TOKEN|TURBO_TEAM/,
    "未接入 remote cache 时不应向工作流注入 TURBO_TOKEN/TURBO_TEAM",
  );
});
