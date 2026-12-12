/**
 * @file seed 环境变量接线门禁
 *
 * seed 读取的每个 SEED_* 开关都必须出现在生产 compose 的 seed environment 中，
 * 否则 .env.prod 里的配置会静默失效（例如 dry-run 实际执行真删）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const seedFiles = [
  "packages/database/prisma/seed.ts",
  "packages/database/prisma/seed-lib.ts",
  "packages/database/prisma/seed-cache.ts",
];

const used = new Set();
for (const file of seedFiles) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  for (const match of source.matchAll(/process\.env\.(SEED_[A-Z0-9_]+)/g)) {
    used.add(match[1]);
  }
}

const compose = fs.readFileSync(
  path.join(root, "docker-compose.prod.yml"),
  "utf8",
);
const wired = new Set(
  [...compose.matchAll(/\b(SEED_[A-Z0-9_]+)\b/g)].map((match) => match[1]),
);

test("seed 读取的 SEED_* 都必须在生产 compose 中接线", () => {
  const missing = [...used].filter((name) => !wired.has(name));
  assert.deepEqual(missing, [], `缺少 compose 接线：${missing.join(", ")}`);
});

test("dry-run 开关必须出现在生产 compose", () => {
  assert.ok(wired.has("SEED_CLEAN_OBSOLETE_MENUS_DRY_RUN"));
});
