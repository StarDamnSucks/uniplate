/**
 * @file Turborepo 构建缓存环境输入契约测试
 *
 * Vite 会在构建期把 VITE_* 内联进前端制品；这些值必须显式进入 Turbo 哈希，
 * 不能依赖框架推断。关闭框架推断后比较不同 VITE_API_BASE_URL 的 admin-web#build hash，
 * 防止后续配置误删 build 任务的环境声明。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TURBO = path.join(ROOT, "node_modules", ".bin", "turbo");

/**
 * 运行 Turbo 构建 dry-run 并解析 JSON
 *
 * @param {string} apiBaseUrl - VITE_API_BASE_URL 的取值
 * @returns {object} Turbo dry-run 结果
 */
function dryRunBuild(apiBaseUrl) {
  const result = spawnSync(
    TURBO,
    [
      "run",
      "build",
      "--dry=json",
      "--framework-inference=false",
      "--output-logs=none",
    ],
    {
      cwd: ROOT,
      env: { ...process.env, VITE_API_BASE_URL: apiBaseUrl },
      encoding: "utf8",
    },
  );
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
 * 提取 admin-web#build 任务
 *
 * @param {object} payload - Turbo dry-run 结果
 * @returns {object} 任务信息
 */
function adminWebBuildTask(payload) {
  const task = payload.tasks.find((item) => item.taskId === "admin-web#build");
  assert.ok(task, "dry-run 结果缺少 admin-web#build 任务");
  return task;
}

test("关闭框架推断后，不同 VITE_API_BASE_URL 仍产生不同的 admin-web#build hash", () => {
  const first = adminWebBuildTask(dryRunBuild("https://a.example"));
  const second = adminWebBuildTask(dryRunBuild("https://b.example"));

  assert.ok(
    first.environmentVariables.specified.env.includes("VITE_*"),
    "build 任务必须显式声明 VITE_* 环境输入",
  );
  assert.notEqual(
    first.hash,
    second.hash,
    "不同 VITE_API_BASE_URL 不应命中同一个 Turbo 构建缓存",
  );
});
