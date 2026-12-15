/**
 * @file 供应链引用固定门禁单测
 *
 * 覆盖 Actions uses 的 SHA + 版本注释、工作流服务容器镜像、
 * Dockerfile FROM/syntax、compose image 与 shell 镜像变量。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  checkComposeSource,
  checkDockerfileSource,
  checkShellScriptSource,
  checkWorkflowSource,
  findPinningViolations,
} from "../check-supply-chain-pinning.mjs";

const SHA = "11d5960a326750d5838078e36cf38b85af677262";
const DIGEST = `sha256:${"a".repeat(64)}`;

test("工作流 uses 固定 SHA 且带版本注释时通过", () => {
  const source = [
    "jobs:",
    "  build:",
    "    steps:",
    `      - uses: actions/checkout@${SHA} # v4.4.0`,
      "      - uses: ./local-action",
  ].join("\n");
  assert.deepEqual(checkWorkflowSource(source, "ci.yml"), []);
});

test("工作流 uses 使用可变 tag 或缺版本注释时报错", () => {
  const source = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    `      - uses: actions/setup-node@${SHA}`,
      "      - uses: pnpm/action-setup@v4 # v4",
  ].join("\n");
  const violations = checkWorkflowSource(source, "ci.yml");

  assert.equal(violations.length, 3);
  assert.equal(violations[0].line, 4);
  assert.match(violations[0].message, /commit SHA/);
  assert.equal(violations[1].line, 5);
  assert.match(violations[1].message, /版本注释/);
  assert.equal(violations[2].line, 6);
  assert.match(violations[2].message, /commit SHA/);
});

test("工作流 services 镜像未固定 digest 时报错", () => {
  const source = [
    "jobs:",
    "  e2e:",
    "    services:",
    "      postgres:",
    "        image: postgres:16",
    "      redis:",
    `        image: redis:7@${DIGEST}`,
  ].join("\n");
  const violations = checkWorkflowSource(source, "ci.yml");

  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 5);
  assert.match(violations[0].message, /postgres:16/);
});

test("Dockerfile FROM 必须带 digest，阶段别名引用除外", () => {
  const source = [
    "# syntax=docker/dockerfile:1.7",
    "FROM node:22-alpine AS builder",
    "FROM node:22-alpine@sha256:" + "b".repeat(64) + " AS runner",
    "FROM builder AS seed",
  ].join("\n");
  const violations = checkDockerfileSource(source, "Dockerfile.api");

  assert.equal(violations.length, 2);
  assert.equal(violations[0].line, 1);
  assert.match(violations[0].message, /syntax/);
  assert.equal(violations[1].line, 2);
  assert.match(violations[1].message, /FROM/);
});

test("Dockerfile 支持 --platform 选项与 pinned syntax", () => {
  const source = [
    `# syntax=docker/dockerfile:1.7@${DIGEST}`,
    `FROM --platform=linux/amd64 node:22-alpine@${DIGEST} AS builder`,
    "FROM builder AS seed",
  ].join("\n");
  assert.deepEqual(checkDockerfileSource(source, "Dockerfile.api"), []);
});

test("compose image 未固定 digest 时报错，本地构建服务除外", () => {
  const source = [
    "services:",
    "  postgres:",
    "    image: postgres:16-alpine3.22",
    "  redis:",
    `    image: redis:7.4-alpine@${DIGEST}`,
    "  api:",
    "    image: uniplate-admin-api",
    "    build:",
    "      context: .",
    "      dockerfile: docker/Dockerfile.api",
  ].join("\n");
  const violations = checkComposeSource(source, "docker-compose.yml");

  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 3);
  assert.match(violations[0].message, /postgres/);
});

test("shell 镜像变量必须带 digest", () => {
  const source = [
    'PG_IMAGE="postgres:16-alpine"',
    `REDIS_IMAGE="redis:7-alpine@${DIGEST}"`,
  ].join("\n");
  const violations = checkShellScriptSource(source, "scripts/docker-smoke.sh");

  assert.equal(violations.length, 1);
  assert.equal(violations[0].line, 1);
  assert.match(violations[0].message, /PG_IMAGE/);
});

test("仓库当前所有供应链引用均已固定", () => {
  assert.deepEqual(findPinningViolations(), []);
});
