/**
 * @file 滚动重启验证相关资产测试（#358）
 *
 * 静态约束覆盖三件容易静默失效的事：
 * 1. nginx 的前置 upstream 必须指向两个 API 槽位并启用被动健康检查；
 * 2. 生产 compose 必须提供双槽位、独立 spool 卷与不同的宿主回环端口；
 * 3. 滚动脚本必须先等每个槽位 /health/ready 通过，验证脚本必须断言零 5xx。
 *
 * 另外用单测覆盖压测探针的统计口径（2xx / 429 / 5xx / 网络错误）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs, runProbe } from "../lib/rolling-probe.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

const COMPOSE = read("docker-compose.prod.yml");
const NGINX = read("docker/nginx.conf");
const ROLLING_DEPLOY_PATH = path.join(ROOT, "scripts", "rolling-deploy.sh");
const ROLLING_CHECK_PATH = path.join(
  ROOT,
  "scripts",
  "rolling-restart-check.sh",
);
const ROLLING_DEPLOY = read("scripts", "rolling-deploy.sh");
const ROLLING_CHECK = read("scripts", "rolling-restart-check.sh");

test("nginx upstream 指向 api-blue / api-green 并启用被动健康检查", () => {
  assert.match(NGINX, /resolver\s+127\.0\.0\.11\s+valid=5s/);
  assert.match(NGINX, /upstream\s+api_upstream\s*\{/);
  const upstream = NGINX.slice(
    NGINX.indexOf("upstream api_upstream"),
    NGINX.indexOf("}", NGINX.indexOf("upstream api_upstream")) + 1,
  );
  assert.match(upstream, /zone\s+api_upstream\s+64k;/);
  for (const slot of ["api-blue", "api-green"]) {
    assert.match(
      upstream,
      new RegExp(`server\\s+${slot}:8080\\s+resolve\\s+max_fails=1\\s+fail_timeout=5s;`),
      `upstream 应包含 ${slot} 且设置被动健康检查参数`,
    );
  }
  assert.match(NGINX, /proxy_pass\s+http:\/\/api_upstream\/;/);
  assert.doesNotMatch(
    NGINX,
    /proxy_pass\s+http:\/\/api:8080\//,
    "不应再直连单实例服务名 api",
  );
  assert.match(NGINX, /proxy_next_upstream\s+error\s+timeout\s+http_503;/);
  assert.match(NGINX, /proxy_next_upstream_tries\s+2;/);
  // 非幂等请求不能放开重试，避免 POST/PATCH 重复写入
  assert.doesNotMatch(NGINX, /proxy_next_upstream[^\n]*non_idempotent/);
});

test("生产 compose 定义双 API 槽位、独立 spool 卷与不同宿主端口", () => {
  assert.match(COMPOSE, /^x-api-common:\s+&api-common$/m);
  assert.match(COMPOSE, /image:\s+uniplate-admin-api:\$\{IMAGE_TAG:-latest\}/);
  assert.match(COMPOSE, /^ {2}api-blue:\n {4}<<: \*api-common$/m);
  assert.match(COMPOSE, /^ {2}api-green:\n {4}<<: \*api-common$/m);
  assert.doesNotMatch(COMPOSE, /^ {2}api:$/m, "旧的单实例 api 服务应已移除");

  assert.match(COMPOSE, /"127\.0\.0\.1:\$\{API_BLUE_PORT:-8080\}:8080"/);
  assert.match(COMPOSE, /"127\.0\.0\.1:\$\{API_GREEN_PORT:-8081\}:8080"/);

  // 每个槽位必须挂载各自独立的 spool 卷（共享会重复重放未确认日志）
  assert.match(COMPOSE, /- operation_log_spool_blue:\/var\/lib\/uniplate\/operation-log-spool/);
  assert.match(COMPOSE, /- operation_log_spool_green:\/var\/lib\/uniplate\/operation-log-spool/);
  assert.match(COMPOSE, /^volumes:\n([\s\S]*)$/m);
  const volumesBlock = COMPOSE.slice(COMPOSE.indexOf("\nvolumes:\n"));
  assert.match(volumesBlock, /^\s+operation_log_spool_blue:$/m);
  assert.match(volumesBlock, /^\s+operation_log_spool_green:$/m);

  // web 依赖两个槽位（任一槽位缺失会导致 nginx 启动解析 upstream 失败）
  const webBlock = COMPOSE.slice(COMPOSE.indexOf("\n  web:\n"));
  assert.match(
    webBlock,
    /depends_on:\n {6}api-blue:\n {8}condition: service_started\n {6}api-green:\n {8}condition: service_started/,
  );
});

test("滚动发布脚本按槽位重建并等待 /health/ready，支持跳过构建与迁移", () => {
  assert.match(ROLLING_DEPLOY, /^set -euo pipefail$/m);
  assert.match(ROLLING_DEPLOY, /for slot in blue green; do/);
  assert.match(
    ROLLING_DEPLOY,
    /up -d --no-deps --force-recreate "\$service"/,
  );
  assert.match(ROLLING_DEPLOY, /\/health\/ready/);
  assert.match(ROLLING_DEPLOY, /--no-build/);
  assert.match(ROLLING_DEPLOY, /--no-migrate/);
  assert.match(ROLLING_DEPLOY, /run --rm migrate/);
  assert.match(ROLLING_DEPLOY, /up -d --wait postgres redis/);
  assert.match(ROLLING_DEPLOY, /ROLLOUT_SETTLE_SECONDS:-6/);
  assert.match(ROLLING_DEPLOY, /IMAGE_TAG/);
});

test("滚动重启验证脚本：持续压测、优雅停止两个槽位并断言零 5xx", () => {
  assert.match(ROLLING_CHECK, /^set -euo pipefail$/m);
  assert.match(ROLLING_CHECK, /^trap cleanup EXIT$/m);
  assert.match(ROLLING_CHECK, /--no-build/);
  assert.match(ROLLING_CHECK, /docker image inspect/);
  assert.match(ROLLING_CHECK, /--network-alias "\$alias"/);
  assert.match(ROLLING_CHECK, /start_api "\$BLUE_NAME" api-blue "\$BLUE_PORT"/);
  assert.match(ROLLING_CHECK, /start_api "\$GREEN_NAME" api-green "\$GREEN_PORT"/);
  assert.match(ROLLING_CHECK, /node scripts\/lib\/rolling-probe\.mjs/);
  assert.match(
    ROLLING_CHECK,
    /--url "http:\/\/127\.0\.0\.1:\$\{WEB_PORT\}\/api\/health\/live"/,
  );
  // 通过 nginx 入口（web 端口）发请求，而不是直连某个 API 槽位
  assert.doesNotMatch(
    ROLLING_CHECK,
    /rolling-probe\.mjs[\s\S]{0,200}BLUE_PORT/,
  );
  // 优雅停止窗口需覆盖 API 60s 的 stop_grace_period
  assert.match(ROLLING_CHECK, /docker stop -t 65 "\$name"/);
  assert.match(ROLLING_CHECK, /restart_slot "\$BLUE_NAME" api-blue "\$BLUE_PORT"/);
  assert.match(ROLLING_CHECK, /restart_slot "\$GREEN_NAME" api-green "\$GREEN_PORT"/);
  assert.match(ROLLING_CHECK, /ROLLOUT_SETTLE_SECONDS:-6/);
  assert.match(ROLLING_CHECK, /\$SERVER_ERRORS" -ne 0/);
  assert.match(ROLLING_CHECK, /\$NETWORK_ERRORS" -ne 0/);
  assert.match(ROLLING_CHECK, /\$OK" -lt 1/);
});

test("滚动脚本具备可执行位且登记了 pnpm 别名", () => {
  for (const file of [ROLLING_DEPLOY_PATH, ROLLING_CHECK_PATH]) {
    assert.ok(
      fs.statSync(file).mode & 0o111,
      `${path.basename(file)} 需要可执行位`,
    );
  }
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["check:rolling"], "bash scripts/rolling-restart-check.sh");
  assert.equal(pkg.scripts["deploy:rolling"], "bash scripts/rolling-deploy.sh");
});

test("滚动脚本 bash 语法检查通过", () => {
  for (const file of [ROLLING_DEPLOY_PATH, ROLLING_CHECK_PATH]) {
    const result = spawnSync("bash", ["-n", file], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
});

test("parseArgs 支持 --key value 与 --key=value", () => {
  assert.deepEqual(
    parseArgs(["--url", "http://x/health", "--interval-ms=10", "--stop-file", "/tmp/s"]),
    { url: "http://x/health", "interval-ms": "10", "stop-file": "/tmp/s" },
  );
});

test("runProbe 统计 2xx / 5xx 并在停止文件出现后退出", async () => {
  let calls = 0;
  const server = http.createServer((_req, res) => {
    calls += 1;
    res.statusCode = calls === 1 ? 200 : 500;
    res.end("x");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rolling-probe-"));
  const stopFile = path.join(dir, "stop");
  const timer = setTimeout(() => fs.writeFileSync(stopFile, "1"), 120);
  try {
    const summary = await runProbe({
      url: `http://127.0.0.1:${address.port}/`,
      intervalMs: 10,
      stopFile,
      maxDurationMs: 5000,
    });
    assert.ok(summary.total >= 2, "应至少发出两次请求");
    assert.equal(summary.statuses["200"], 1);
    assert.equal(summary.ok, 1);
    assert.equal(summary.statuses["500"], summary.total - 1);
    assert.equal(summary.serverErrors, summary.total - 1);
    assert.equal(summary.networkErrors, 0);
    assert.equal(summary.throttled, 0);
  } finally {
    clearTimeout(timer);
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runProbe 把连接失败与超时计入 networkErrors，429 单独计数", async () => {
  let calls = 0;
  const server = http.createServer((_req, res) => {
    calls += 1;
    res.statusCode = calls === 1 ? 429 : 401;
    res.end("x");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rolling-probe-"));
  try {
    const httpSummary = await runProbe({
      url: `http://127.0.0.1:${address.port}/`,
      intervalMs: 10,
      maxDurationMs: 60,
    });
    assert.equal(httpSummary.statuses["429"], 1);
    assert.equal(httpSummary.throttled, 1);
    assert.equal(httpSummary.clientErrors, httpSummary.total - 1);
    assert.equal(httpSummary.serverErrors, 0);

    const networkSummary = await runProbe({
      url: "http://127.0.0.1:1/",
      intervalMs: 5,
      maxDurationMs: 40,
      requestTimeoutMs: 100,
      fetchImpl: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });
    assert.ok(networkSummary.total >= 1);
    assert.equal(networkSummary.networkErrors, networkSummary.total);
    assert.equal(networkSummary.ok, 0);
    assert.ok(networkSummary.samples.length >= 1);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
