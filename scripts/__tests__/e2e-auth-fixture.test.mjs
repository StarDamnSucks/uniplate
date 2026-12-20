/**
 * @file E2E 认证共享会话 fixture 的静态门禁（#329）
 *
 * 兜住两类容易被后续改动破坏的约束：
 * 1. 已使用认证 fixture 的 spec 不应再在 beforeEach 里逐用例 loginAs 管理员；
 * 2. 共享会话只存在于 worker 进程内存，不落盘（跨 worker / shard 共享会破坏单会话策略）。
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const e2eDir = join(repoRoot, "tests/e2e");

/** 仍需要显式登录（登录页/登录失败/切换用户）的 spec 必须从 base fixture 导入 */
const EXPLICIT_LOGIN_SPECS = [
  "auth.spec.ts",
  "auth-advanced.spec.ts",
  "auth-session.spec.ts",
  "data-scope.spec.ts",
  "rbac-permissions.spec.ts",
  "keyboard-accessibility.spec.ts",
];

test("使用认证 fixture 的 spec 不得在 beforeEach 中逐用例 loginAs", () => {
  const failures = [];
  for (const name of readdirSync(e2eDir).filter((f) => f.endsWith(".spec.ts"))) {
    const source = readFileSync(join(e2eDir, name), "utf8");
    if (!source.includes('from "./fixtures/auth"')) continue;
    const blocks = source.match(/test\.beforeEach\([\s\S]*?\n\s*\}\);/g) ?? [];
    for (const block of blocks) {
      if (/\bloginAs\s*\(/.test(block)) {
        failures.push(`${name} 的 beforeEach 仍在调用 loginAs()`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("登录页/登录失败/切换用户相关 spec 继续使用 base fixture 显式登录", () => {
  for (const name of EXPLICIT_LOGIN_SPECS) {
    const source = readFileSync(join(e2eDir, name), "utf8");
    assert.match(
      source,
      /from "\.\/fixtures\/base"/,
      `${name} 必须继续从 fixtures/base 导入，避免用例在未登录场景下被默认注入管理员会话`,
    );
  }
});

test("管理员共享会话只保存在 worker 进程内存，不通过文件跨 worker 共享", () => {
  const source = readFileSync(
    join(e2eDir, "helpers/admin-session.ts"),
    "utf8",
  );
  assert.equal(
    /from ["']node:fs["']|\bwriteFileSync\b|\breadFileSync\b/.test(source),
    false,
    "admin-session.ts 不应读写文件：跨 shard/worker 共享会话会互相覆盖 refreshTokenHash",
  );
  assert.match(source, /let apiContext: APIRequestContext \| null = null/);
});
