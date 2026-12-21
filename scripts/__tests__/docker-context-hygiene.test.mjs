/**
 * @file Docker 构建上下文隔离的行为测试
 *
 * 两个 Dockerfile 都有 `COPY . .`，因此 `.dockerignore` 是镜像构建边界的
 * 唯一防线：本地 worktree、运行时目录、缓存、凭据与内部资料既不该拖慢
 * 上下文传输，也不该被复制进 builder 层。
 *
 * 这里用临时目录和真实 Docker Buildx（`FROM scratch` + `COPY . /ctx`）
 * 生成一次构建上下文，检查忽略结果而不是解析规则文本。无 Docker 时跳过，
 * 由 `pnpm check:docker` 的完整镜像冒烟覆盖。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DOCKERIGNORE = path.join(ROOT, ".dockerignore");

/** 本机是否具备执行纯本地 Buildx 导出的最小 Docker 环境。 */
function dockerBuildxReady() {
  const info = spawnSync("docker", ["info"], { stdio: "ignore" });
  if (info.status !== 0) return false;
  const buildx = spawnSync("docker", ["buildx", "version"], {
    stdio: "ignore",
  });
  return buildx.status === 0;
}

test(
  "Docker 构建上下文排除本地目录与凭据，同时保留构建所需源码",
  { skip: dockerBuildxReady() ? false : "本机没有可用的 Docker Buildx" },
  (t) => {
    const tmp = fs.mkdtempSync(
      path.join(os.tmpdir(), "uniplate-docker-context-"),
    );
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const context = path.join(tmp, "context");
    const output = path.join(tmp, "output");
    const dockerfile = path.join(tmp, "Dockerfile.probe");
    fs.mkdirSync(context, { recursive: true });
    fs.mkdirSync(output, { recursive: true });
    fs.copyFileSync(DOCKERIGNORE, path.join(context, ".dockerignore"));
    fs.writeFileSync(dockerfile, "FROM scratch\nCOPY . /ctx\n");

    const keptFiles = [
      "package.json",
      "pnpm-lock.yaml",
      "docker/Dockerfile.api",
      "docker/Dockerfile.web",
      "apps/admin-api/src/main.ts",
      "packages/system-core/src/index.ts",
    ];
    // 仅用于验证路径是否进入构建上下文，内容不是任何真实凭据。
    const excludedFiles = [
      ".dsh-worktrees/worktree/fix/probe/secret.txt",
      ".worktrees/chore/probe/secret.txt",
      ".mnemon/index/probe.json",
      ".agents/probe.md",
      ".superpowers/probe.md",
      ".turbo/cache/probe",
      ".pnpm-store/v4/probe",
      "playwright/.cache/ms-playwright/probe",
      "playwright-report/index.html",
      "test-results/probe.txt",
      "coverage/index.html",
      "data/spool/probe.ndjson",
      "backups/probe.bin",
      "sql/probe.sql",
      ".drill/probe.bin",
      "AGENTS.md",
      ".dsh-kanban.json",
      "skills-lock.json",
      ".envrc",
      ".env.prod",
      "apps/admin-api/.env",
      "apps/admin-api/.envrc.local",
      "docs/internal/probe.md",
      "node_modules/probe/index.js",
    ];
    for (const file of [...keptFiles, ...excludedFiles]) {
      const target = path.join(context, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "probe\n");
    }

    const build = spawnSync(
      "docker",
      [
        "buildx",
        "build",
        "--output",
        `type=local,dest=${output}`,
        "--file",
        dockerfile,
        context,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(
      build.status,
      0,
      `docker buildx 生成构建上下文失败：\n${build.stderr}\n${build.stdout}`,
    );

    const exported = path.join(output, "ctx");
    for (const file of keptFiles) {
      assert.ok(
        fs.existsSync(path.join(exported, file)),
        `构建上下文不应丢失构建所需文件：${file}`,
      );
    }
    for (const file of excludedFiles) {
      assert.equal(
        fs.existsSync(path.join(exported, file)),
        false,
        `.dockerignore 未排除本地文件：${file}`,
      );
    }
  },
);
