/**
 * @file 内联主题脚本 CSP 哈希一致性测试
 *
 * index.html 的主题脚本内联后必须由 nginx CSP 的 sha256 白名单放行，
 * 否则生产页面会因 CSP 拦截而闪烁/报错。脚本内容变化时这里会先失败，
 * 提醒同步更新 docker/nginx.conf。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

test("index.html 主题脚本已内联，且 nginx CSP 哈希与脚本内容一致", () => {
  const html = fs.readFileSync(
    path.join(ROOT, "apps/admin-web/index.html"),
    "utf8",
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, "apps/admin-web/public/theme-init.js")),
    false,
    "public/theme-init.js 应已删除，避免继续发出阻塞请求",
  );
  assert.doesNotMatch(html, /<script[^>]*\bsrc=["']\/theme-init\.js["']/);

  const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(
    inlineScripts.length,
    1,
    "index.html 应有且仅有一个内联主题脚本",
  );
  const hash = createHash("sha256")
    .update(inlineScripts[0][1])
    .digest("base64");

  const nginx = fs.readFileSync(path.join(ROOT, "docker/nginx.conf"), "utf8");
  assert.ok(
    nginx.includes(`'sha256-${hash}'`),
    `docker/nginx.conf 的 CSP 缺少主题脚本哈希 'sha256-${hash}'`,
  );
});
