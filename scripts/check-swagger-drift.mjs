#!/usr/bin/env node
/**
 * @file OpenAPI 文档漂移检查
 *
 * 从 Nest 应用重新导出 OpenAPI 文档，并与仓库中已提交的
 * `api-swagger.json` 做字节级比对。用于 CI 拦截「改了 DTO/装饰器
 * 但忘记重新生成文档」的漂移。
 *
 * 与 `pnpm check:api-types` 的分工：
 * - 本脚本校验 `api-swagger.json` 与后端代码一致；
 * - `check:api-types` 校验 `api-schema.d.ts` 与 `api-swagger.json` 一致。
 *
 * 运行前需 PostgreSQL 与 Redis 可用（应用启动依赖两者）。
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { repoRoot } from "./lib/repo.mjs";

const root = repoRoot();
const apiDir = resolve(root, "apps/admin-api");

/** 生成文档：失败通常是数据库/Redis 不可用 */
try {
  execFileSync(
    resolve(apiDir, "node_modules/.bin/ts-node"),
    ["-r", "tsconfig-paths/register", "scripts/generate-swagger.ts"],
    {
      cwd: apiDir,
      stdio: "inherit",
      env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "development" },
    },
  );
} catch {
  console.error(
    "❌ OpenAPI 文档生成失败：请确认 PostgreSQL 与 Redis 可用，且 apps/admin-api/.env 存在",
  );
  process.exit(1);
}

/** 比对生成物：有差异即说明文档未随代码更新 */
try {
  execFileSync("git", ["diff", "--exit-code", "--", "api-swagger.json"], {
    cwd: root,
    stdio: "inherit",
  });
} catch {
  console.error(
    "❌ api-swagger.json 与代码不一致：请运行 pnpm gen:swagger 并提交生成物",
  );
  process.exit(1);
}

console.log("✔ OpenAPI 文档与代码一致（无漂移）");
