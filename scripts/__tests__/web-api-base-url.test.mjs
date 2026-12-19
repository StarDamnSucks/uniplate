/**
 * @file 前端构建期 API 基础地址的接线约定测试
 *
 * VITE_API_BASE_URL 由 Vite 在构建期内联进产物，源码里的默认值 "/api" 只能兜底。
 * 这里守住三条静默失效路径：Dockerfile.web 漏声明 ARG/ENV、compose 漏透传 build arg、
 * 前端缺少 .env.example 导致本地无法发现该变量。真实镜像产物由 `pnpm check:docker` 与
 * `docker build --build-arg VITE_API_BASE_URL=...` 验证。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * 读取仓库内 UTF-8 文本文件
 *
 * @param {string} relativePath - 相对仓库根目录的路径
 * @returns {string} 文件内容
 */
function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

test("Dockerfile.web 在前端构建前声明 ARG 并通过 ENV 传入 VITE_API_BASE_URL", () => {
  const lines = readRepoFile("docker/Dockerfile.web").split("\n");
  const builderStart = lines.findIndex((line) =>
    /^FROM\s+\S+\s+AS\s+builder$/.test(line),
  );
  const runnerStart = lines.findIndex((line) =>
    /^FROM\s+\S+\s+AS\s+runner$/.test(line),
  );
  const argLine = lines.findIndex(
    (line) => line.trim() === "ARG VITE_API_BASE_URL",
  );
  const envLine = lines.findIndex((line) =>
    /^ENV\s+VITE_API_BASE_URL=\$VITE_API_BASE_URL$/.test(line.trim()),
  );
  const buildLine = lines.findIndex(
    (line) => line.trim() === "RUN pnpm -F admin-web build",
  );

  assert.ok(builderStart >= 0, "Dockerfile.web 应包含 builder 阶段");
  assert.ok(runnerStart > builderStart, "Dockerfile.web 应包含 runner 阶段");
  assert.ok(
    argLine > builderStart,
    "VITE_API_BASE_URL 的 ARG 应位于 builder 阶段",
  );
  assert.ok(envLine > argLine, "应在 ARG 之后用 ENV 把构建参数暴露给构建命令");
  assert.ok(
    buildLine > envLine,
    "VITE_API_BASE_URL 应在 pnpm -F admin-web build 之前生效",
  );
  assert.ok(buildLine < runnerStart, "前端构建必须发生在 builder 阶段");
});

test("docker-compose.prod.yml 把 VITE_API_BASE_URL 透传为 web 构建参数", () => {
  const compose = readRepoFile("docker-compose.prod.yml");
  const marker = "\n  web:\n";
  const start = compose.indexOf(marker);
  assert.ok(start >= 0, "docker-compose.prod.yml 应包含 web 服务");
  const rest = compose.slice(start + marker.length);
  const next = rest.search(/\n {2}[a-zA-Z0-9_-]+:\n/);
  const web = next === -1 ? rest : rest.slice(0, next);

  assert.match(
    web,
    /^\s+args:\n(?:[ \t]+#.*\n)*\s+VITE_API_BASE_URL: \$\{VITE_API_BASE_URL:-\}$/m,
    "web.build.args 必须透传 VITE_API_BASE_URL，留空时使用默认值",
  );
});

test("apps/admin-web/.env.example 提供 VITE_API_BASE_URL 并说明仅构建期生效", () => {
  const example = readRepoFile("apps/admin-web/.env.example");

  assert.match(
    example,
    /^VITE_API_BASE_URL=\/api$/m,
    "示例应给出默认的 /api 取值",
  );
  assert.match(example, /只在构建期生效/, "应说明该变量只在构建期生效");
  assert.match(example, /重新构建/, "应说明修改后需要重新构建");
});
