/**
 * @file k6 压测 429 门槛保护（issue #413）
 *
 * 守住三条容易被改回去的约定：
 *  1. 429 率用独立的 `http_rate_limited` Rate 指标与阈值；
 *  2. 延迟阈值只统计 `expected_response:true`，避免 429/5xx 的快速响应稀释 p95/p99；
 *  3. 所有场景都继承或显式保留 429 阈值，登录的原始 http.post 也计入 429。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const K6_DIR = path.join(ROOT, "tests", "performance", "k6");

const readK6 = (file) => fs.readFileSync(path.join(K6_DIR, file), "utf8");

test("baseThresholds 单列 429 率，并把延迟阈值限定到预期响应", async () => {
  // k6 在运行时注入 __ENV；Node 里补一个空对象即可导入纯配置模块
  globalThis.__ENV = {};
  const config = await import(
    pathToFileURL(path.join(K6_DIR, "lib", "config.js")).href
  );
  const thresholds = config.baseThresholds();

  assert.ok(
    Array.isArray(thresholds.http_rate_limited),
    "缺少 http_rate_limited 阈值",
  );
  assert.match(thresholds.http_rate_limited.join(" "), /rate<\d/);

  const latencyKeys = Object.keys(thresholds).filter((key) =>
    key.startsWith("http_req_duration"),
  );
  assert.ok(latencyKeys.length > 0, "缺少延迟阈值");
  for (const key of latencyKeys) {
    assert.match(
      key,
      /expected_response:true/,
      `延迟阈值 ${key} 未限定 expected_response:true`,
    );
  }

  // 覆盖部分阈值时不应意外丢掉 429 阈值
  const overridden = config.baseThresholds({ checks: ["rate>0.9"] });
  assert.ok(overridden.http_rate_limited, "overrides 后丢失了 429 阈值");
});

test("所有 k6 场景保留 429 阈值，延迟阈值都限定为预期响应", () => {
  for (const file of ["smoke.js", "load.js", "stress.js", "soak.js", "spike.js"]) {
    const source = readK6(file);
    // smoke 用 baseThresholds 覆盖、load/soak 直接复用 baseOptions，
    // 都会继承 429 阈值；重写 thresholds 的 stress/spike 必须显式单列。
    if (file === "smoke.js") {
      assert.match(source, /baseThresholds\(/, "smoke.js 应基于 baseThresholds");
    }
    if (file === "stress.js" || file === "spike.js") {
      assert.match(source, /http_rate_limited/, `${file} 未单列 429 阈值`);
    }
    const keys = [
      ...source.matchAll(/["']?(http_req_duration(?:\{[^}]*\})?)["']?\s*:/g),
    ].map((match) => match[1]);
    for (const key of keys) {
      assert.match(
        key,
        /expected_response:true/,
        `${file} 的延迟阈值 ${key} 未限定 expected_response:true`,
      );
    }
  }
});

test("429 计数覆盖 client.request 与登录的原始请求", () => {
  const client = readK6("lib/client.js");
  const auth = readK6("lib/auth.js");

  assert.match(client, /new Rate\("http_rate_limited"\)/);
  assert.match(client, /export function observeRateLimit/);
  assert.match(client, /observeRateLimit\(response/);
  assert.match(auth, /observeRateLimit\(response, tags\)/);
});
