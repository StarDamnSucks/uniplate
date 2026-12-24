/**
 * @file 固定容器视觉回归编排单测
 *
 * 覆盖目标地址改写、远程库显式放行、更新参数与“禁止 CI 静默跳过截图断言”
 * 的配置约束；真实截图对比由 `pnpm test:visual` 在容器中执行。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  parseVisualArgs,
  resolveVisualPlatform,
  resolveVisualEnv,
  rewriteLoopbackForContainer,
} from "../visual-test.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("回环数据库与 Redis 地址改写为容器宿主机，并自动放行", () => {
  const env = resolveVisualEnv({
    E2E_DATABASE_URL:
      "postgresql://user:password@localhost:5432/uniplate_e2e?schema=public",
    E2E_REDIS_URL: "redis://127.0.0.1:6379/1",
  });
  assert.equal(
    env.E2E_DATABASE_URL,
    "postgresql://user:password@host.docker.internal:5432/uniplate_e2e?schema=public",
  );
  assert.equal(env.E2E_REDIS_URL, "redis://host.docker.internal:6379/1");
  assert.equal(env.E2E_ALLOW_REMOTE_DB, "1");
  assert.equal(env.E2E_ALLOW_REMOTE_REDIS, "1");
});

test("IPv6 回环与未显式放行的远程主机保持守卫语义", () => {
  assert.equal(
    rewriteLoopbackForContainer("postgresql://user:pass@[::1]:5432/uniplate_e2e"),
    "postgresql://user:pass@host.docker.internal:5432/uniplate_e2e",
  );
  const env = resolveVisualEnv({
    E2E_DATABASE_URL:
      "postgresql://user:password@db.internal.example:5432/uniplate_e2e",
    E2E_REDIS_URL: "redis://cache.internal.example:6379/1",
  });
  assert.equal(
    env.E2E_DATABASE_URL,
    "postgresql://user:password@db.internal.example:5432/uniplate_e2e",
  );
  assert.equal(env.E2E_ALLOW_REMOTE_DB, undefined);
  assert.equal(env.E2E_ALLOW_REMOTE_REDIS, undefined);
});

test("显式远程放行与 CI 标记透传到容器", () => {
  const env = resolveVisualEnv({
    VISUAL_E2E_DATABASE_URL:
      "postgresql://user:password@db.internal.example:5432/uniplate_e2e",
    VISUAL_E2E_REDIS_URL: "redis://cache.internal.example:6379/1",
    E2E_ALLOW_REMOTE_DB: "1",
    E2E_ALLOW_REMOTE_REDIS: "1",
    CI: "true",
  });
  assert.equal(env.E2E_ALLOW_REMOTE_DB, "1");
  assert.equal(env.E2E_ALLOW_REMOTE_REDIS, "1");
  assert.equal(env.CI, "true");
});

test("参数只接受默认运行或显式更新基线候选", () => {
  assert.deepEqual(parseVisualArgs([]), { updateSnapshots: false });
  assert.deepEqual(parseVisualArgs(["--update-snapshots"]), {
    updateSnapshots: true,
  });
  assert.throws(() => parseVisualArgs(["--unknown"]), /未知参数/);
});

test("容器平台跟随宿主机架构，避免 Apple Silicon 模拟 amd64", () => {
  assert.equal(resolveVisualPlatform("arm64"), "linux/arm64");
  assert.equal(resolveVisualPlatform("x64"), "linux/amd64");
  assert.throws(() => resolveVisualPlatform("ia32"), /不支持的宿主机架构/);
});

test("视觉配置不再在 CI 下忽略截图断言", () => {
  const config = fs.readFileSync(
    path.join(ROOT, "tests/visual/playwright.config.ts"),
    "utf8",
  );
  assert.doesNotMatch(config, /ignoreSnapshots/);
  assert.match(config, /snapshotPathTemplate/);
});

test("视觉镜像基座与浏览器版本固定到 Playwright 1.66.1 digest", () => {
  const dockerfile = fs.readFileSync(
    path.join(ROOT, "docker/Dockerfile.visual"),
    "utf8",
  );
  assert.match(
    dockerfile,
    /FROM mcr\.microsoft\.com\/playwright:v1\.66\.1-noble@sha256:[0-9a-f]{64}/,
  );
  assert.match(dockerfile, /ARG NODE_VERSION=26\.15\.0/);
  assert.match(dockerfile, /pnpm@11\.8\.0/);
  // Node 26 基础镜像不再自带 corepack，镜像构建必须走 npm 全局安装
  assert.doesNotMatch(dockerfile, /\/usr\/bin\/corepack/);
});
