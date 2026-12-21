/**
 * @file 开发 compose 多 worktree 并存的契约单测
 *
 * 多个 worktree 同时 `docker compose up -d` 时，容器名与宿主机端口不能冲突：
 * compose 不应写死 container_name，端口必须可通过变量覆盖，pgAdmin 默认不启动。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

/** 读取仓库根目录的文本文件 */
function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

/** 取出开发 compose 中指定服务的配置块 */
function serviceBlock(name) {
  const compose = read("docker-compose.yml");
  const start = compose.search(new RegExp(`^ {2}${name}:$`, "m"));
  assert.notEqual(start, -1, `docker-compose.yml 中应有 ${name} 服务`);
  const rest = compose.slice(start + 1);
  const next = rest.search(/^ {2}[a-z][a-z0-9_-]*:$|^[a-z][a-z0-9_-]*:$/m);
  return next === -1 ? compose.slice(start) : compose.slice(start, start + 1 + next);
}

test("开发 compose 不写死容器名，容器由 Compose 项目名隔离", () => {
  assert.doesNotMatch(read("docker-compose.yml"), /^\s*container_name:/m);
});

test("开发 compose 的宿主机端口可覆盖且保留默认值", () => {
  const compose = read("docker-compose.yml");
  const ports = [
    ["POSTGRES_PORT", "5432"],
    ["REDIS_PORT", "6379"],
    ["PGADMIN_PORT", "5050"],
  ];
  for (const [name, port] of ports) {
    assert.match(
      compose,
      new RegExp(`127\\.0\\.0\\.1:\\$\\{${name}:-${port}\\}:`),
      `${name} 应以 \${${name}:-${port}} 形式可覆盖`,
    );
  }
});

test("pgAdmin 默认不启动，需要显式 --profile pgadmin", () => {
  assert.match(serviceBlock("pgadmin"), /profiles:\s*\["pgadmin"\]/);
});

test("README 说明每个 worktree 使用独立 .env 或 COMPOSE_PROJECT_NAME", () => {
  const readme = read("README.md");
  assert.match(readme, /COMPOSE_PROJECT_NAME/);
  assert.match(readme, /POSTGRES_PORT/);
  assert.match(readme, /E2E_DATABASE_URL/);
});
