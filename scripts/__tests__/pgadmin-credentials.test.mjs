/**
 * @file pgAdmin 开发凭据门禁
 *
 * docker-compose.yml 不再内置 pgAdmin 默认口令：必须由根目录 .env 显式提供，
 * 未设置或为空时 pgAdmin 容器应拒绝启动。防止弱默认口令在后续修改中回归。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

/** 取出开发 compose 中 pgadmin 服务的配置块 */
function readPgadminBlock() {
  const compose = fs.readFileSync(
    path.join(ROOT, "docker-compose.yml"),
    "utf8",
  );
  const start = compose.search(/^ {2}pgadmin:$/m);
  assert.notEqual(start, -1, "docker-compose.yml 中应有 pgadmin 服务");
  const rest = compose.slice(start + 1);
  const next = rest.search(/^ {2}[a-z][a-z0-9_-]*:$|^[a-z][a-z0-9_-]*:$/m);
  return next === -1
    ? compose.slice(start)
    : compose.slice(start, start + 1 + next);
}

/** 解析 key=value 形式的 .env 示例文件 */
function readEnvExample(relativePath) {
  const fullPath = path.join(ROOT, relativePath);
  assert.ok(fs.existsSync(fullPath), `${relativePath} 不存在`);
  return new Map(
    fs
      .readFileSync(fullPath, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

test("开发 compose 的 pgAdmin 位于 profile 且不保留弱默认值", () => {
  const block = readPgadminBlock();
  // pgAdmin 默认不启动：Compose 会对所有服务做插值，因此凭据不能用 :? 必填，
  // 否则未启用 profile 的默认 up 也会失败。
  assert.match(block, /profiles:\s*\["pgadmin"\]/);
  for (const key of ["PGADMIN_DEFAULT_EMAIL", "PGADMIN_DEFAULT_PASSWORD"]) {
    // 不允许 ${VAR:?提示}：未启用 profile 时也会被插值。
    assert.doesNotMatch(
      block,
      new RegExp(`${key}:\\s*\\$\\{${key}:\\?[^}]+\\}`),
      `${key} 不能用 :? 必填插值，否则默认 up 失败`,
    );
    // 不得出现 ${VAR:-默认值} 形式的兜底（只允许空默认值）。
    assert.doesNotMatch(
      block,
      new RegExp(`${key}:\\s*\\$\\{${key}:-[^}]`),
      `${key} 不应保留默认值`,
    );
    // 允许空默认值：只在启用 profile 时由 pgAdmin 入口脚本拒绝空凭据。
    assert.match(block, new RegExp(`${key}:\\s*\\$\\{${key}:-\\}`));
  }
  assert.doesNotMatch(block, /admin123|admin@uniplate\.com/);
});

test("根目录 .env.example 给出 pgAdmin 变量且口令留空", () => {
  const values = readEnvExample(".env.example");
  assert.ok(values.has("PGADMIN_DEFAULT_EMAIL"), "缺少 PGADMIN_DEFAULT_EMAIL");
  assert.ok(
    values.has("PGADMIN_DEFAULT_PASSWORD"),
    "缺少 PGADMIN_DEFAULT_PASSWORD",
  );
  assert.equal(
    values.get("PGADMIN_DEFAULT_PASSWORD"),
    "",
    "示例口令必须留空，由使用者显式设置",
  );
});

test("README 说明 pgAdmin 凭据的配置方式，不再列出默认弱口令", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(readme, /PGADMIN_DEFAULT_EMAIL/);
  assert.match(readme, /PGADMIN_DEFAULT_PASSWORD/);
  assert.match(readme, /openssl rand/);
  assert.doesNotMatch(
    readme,
    /pgAdmin 4[^\n]*admin@uniplate\.com[^\n]*admin123/,
  );
});

test("运维 Runbook 不再记录 pgAdmin 默认弱口令", () => {
  const runbook = fs.readFileSync(
    path.join(ROOT, "docs/database/operations-runbook.md"),
    "utf8",
  );
  assert.doesNotMatch(runbook, /admin@uniplate\.com[^\n]*admin123/);
  assert.match(runbook, /PGADMIN_DEFAULT_PASSWORD/);
});
