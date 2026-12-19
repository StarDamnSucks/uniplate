/**
 * @file Node 版本契约单测
 *
 * engines.node 必须与 .nvmrc、CI、镜像使用的已验证主版本一致，
 * 避免在未验证的新主版本上安装依赖。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const pkg = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
);
const nvmrc = fs.readFileSync(path.join(ROOT, ".nvmrc"), "utf8").trim();
const major = Number.parseInt(nvmrc, 10);

test(".nvmrc 声明有效的 Node 主版本", () => {
  assert.match(nvmrc, /^\d+$/);
  assert.ok(Number.isInteger(major));
});

test("engines.node 只允许 .nvmrc 对应的已验证主版本", () => {
  assert.equal(
    pkg.engines?.node,
    `>=${major}.0.0 <${major + 1}.0.0`,
    "engines.node 必须同时限制下限和下一个主版本上限",
  );
});

test("pnpm-workspace.yaml 启用 engineStrict 拒绝未验证的 Node 版本", () => {
  const workspace = fs.readFileSync(
    path.join(ROOT, "pnpm-workspace.yaml"),
    "utf8",
  );
  assert.match(
    workspace,
    /^engineStrict:\s*true\s*$/m,
    "未启用 engineStrict 时 pnpm 只告警，仍会继续安装依赖",
  );
});

test("CI 的 setup-node 使用与 .nvmrc 一致的主版本", () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github/workflows/ci.yml"),
    "utf8",
  );
  const versions = [
    ...workflow.matchAll(/^\s*node-version:\s*(\S+)\s*$/gm),
  ].map((match) => match[1]);
  assert.ok(versions.length > 0, "CI 未声明 node-version");
  for (const version of versions) {
    assert.equal(version, String(major), `CI node-version 应为 ${major}`);
  }
});

test("Dockerfile 基础镜像使用与 .nvmrc 一致的 Node 主版本", () => {
  for (const file of ["docker/Dockerfile.api", "docker/Dockerfile.web"]) {
    const dockerfile = fs.readFileSync(path.join(ROOT, file), "utf8");
    const majors = [...dockerfile.matchAll(/^FROM node:(\d+)-/gm)].map(
      (match) => match[1],
    );
    assert.ok(majors.length > 0, `${file} 未使用 node 基础镜像`);
    for (const value of majors) {
      assert.equal(value, String(major), `${file} 的 node 镜像应为 ${major}`);
    }
  }
});

test("文档中的 Node 环境要求包含主版本上限", () => {
  for (const doc of ["README.md", "CONTRIBUTING.md"]) {
    const content = fs.readFileSync(path.join(ROOT, doc), "utf8");
    assert.ok(
      content.includes(`Node.js >= ${major} < ${major + 1}`),
      `${doc} 应写明 Node.js >= ${major} < ${major + 1}`,
    );
  }
});
