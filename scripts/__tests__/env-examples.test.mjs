/**
 * @file 环境变量示例文件的契约单测
 *
 * 新环境按文档初始化时最容易踩的坑：seed 需要 NODE_ENV=development，
 * 而 API 需要 JWT_SECRET / REDIS_URL。示例文件缺失或键不全时，
 * 排错成本远高于写一个断言。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** 读取 .env.example 并解析键名 */
function readKeys(relativePath) {
  const fullPath = path.join(ROOT, relativePath);
  assert.ok(fs.existsSync(fullPath), `${relativePath} 不存在`);
  const content = fs.readFileSync(fullPath, "utf8");
  return new Map(
    content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

test("apps/admin-api/.env.example 应包含启动所需的全部键", () => {
  const keys = readKeys("apps/admin-api/.env.example");
  for (const key of ["NODE_ENV", "DATABASE_URL", "REDIS_URL", "JWT_SECRET"]) {
    assert.ok(keys.has(key), `缺少 ${key}`);
  }
  assert.equal(keys.get("NODE_ENV"), "development");
  // 示例值必须是占位符：真实密钥不能进仓库
  assert.match(keys.get("JWT_SECRET"), /change-me/i);
});

test("packages/database/.env.example 应包含 Prisma CLI 所需的键", () => {
  const keys = readKeys("packages/database/.env.example");
  for (const key of ["NODE_ENV", "DATABASE_URL"]) {
    assert.ok(keys.has(key), `缺少 ${key}`);
  }
  assert.equal(keys.get("NODE_ENV"), "development");
});

test("staging 模板复用生产 compose 变量并显式开启 Swagger", () => {
  const prod = readKeys(".env.prod.example");
  const staging = readKeys(".env.staging.example");

  assert.equal(staging.get("NODE_ENV"), "production");
  assert.equal(staging.get("SWAGGER_ENABLED"), "true");

  // 生产模板的每个变量都必须在 staging 模板中有对应项，避免后续新增接线时漏同步；
  // staging 只允许多出用于说明独立部署的 NODE_ENV。
  for (const key of prod.keys()) {
    assert.ok(staging.has(key), `.env.staging.example 缺少 ${key}`);
  }
  const stagingOnly = [...staging.keys()].filter((key) => !prod.has(key));
  assert.deepEqual(stagingOnly, ["NODE_ENV"]);
});

test(".gitignore 允许提交 staging 模板但仍忽略真实 .env.staging", () => {
  const ignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  assert.match(ignore, /^!\.env\.staging\.example$/m);
  assert.doesNotMatch(ignore, /^!\.env\.staging$/m);
});

test("staging 文档与代码定义一致并给出可复现的启动步骤", () => {
  const envSource = fs.readFileSync(
    path.join(ROOT, "apps/admin-api/src/config/env.ts"),
    "utf8",
  );
  // 方案 A 的定义依赖 NODE_ENV 枚举不包含 staging；若未来改为方案 B，需同步重写
  // 本测试与 staging 文档，避免文档声称“没有 staging 枚举”而代码已支持。
  assert.match(
    envSource,
    /NODE_ENV:\s*z\.enum\(\["development",\s*"test",\s*"production"\]\)/,
  );

  for (const doc of [
    "README.md",
    "docs/database/operations-runbook.md",
    "docs/database/staging-runbook.md",
  ]) {
    const content = fs.readFileSync(path.join(ROOT, doc), "utf8");
    assert.match(content, /NODE_ENV=production/, `${doc} 未说明 staging 的 NODE_ENV`);
    assert.match(content, /SWAGGER_ENABLED=true/, `${doc} 未说明 staging 开启 Swagger`);
  }

  const runbook = fs.readFileSync(
    path.join(ROOT, "docs/database/staging-runbook.md"),
    "utf8",
  );
  for (const step of [
    "install -m 600 .env.staging.example .env.staging",
    "docker compose -f docker-compose.prod.yml --env-file .env.staging up -d --build",
    "docker compose -f docker-compose.prod.yml --env-file .env.staging run --rm seed",
    "scripts/setup-db-roles.sql",
    "https://staging-admin.example.com/api/swagger/",
  ]) {
    assert.ok(runbook.includes(step), `staging-runbook.md 缺少启动/验收步骤：${step}`);
  }
});

test("文档中的 seed 命令必须显式带上 NODE_ENV=development", () => {
  for (const doc of ["README.md", "CONTRIBUTING.md"]) {
    const content = fs.readFileSync(path.join(ROOT, doc), "utf8");
    const seedLines = content
      .split("\n")
      .filter(
        (line) =>
          line.includes("@uniplate/database seed") && !line.startsWith("#"),
      );
    assert.ok(seedLines.length > 0, `${doc} 未给出 seed 命令`);
    for (const line of seedLines) {
      assert.match(
        line,
        /NODE_ENV=development/,
        `${doc} 的 seed 命令缺少 NODE_ENV=development：${line.trim()}`,
      );
    }
  }
});

test("文档复制 .env 时必须直接以 600 权限创建", () => {
  // .env 里是真实密钥：先 cp 再 chmod 会留下一个全局可读的窗口，
  // 所以统一用 install -m 600；已存在的文件由随后的 chmod 收紧。
  for (const doc of ["README.md", "CONTRIBUTING.md"]) {
    const lines = fs.readFileSync(path.join(ROOT, doc), "utf8").split("\n");
    const copies = lines.filter((line) =>
      /^\s*(?:cp|install)\s+.*\.env(?:\.example)?\b/.test(line),
    );
    assert.ok(copies.length > 0, `${doc} 未给出 .env 初始化命令`);
    for (const line of copies) {
      assert.match(
        line,
        /^\s*install -m 600 /,
        `${doc} 的 .env 初始化必须使用 install -m 600：${line.trim()}`,
      );
    }
  }
});

test("server-core 不应保留会误导人的 .env.example", () => {
  // server-core 不加载 .env：示例放在这里只会让人以为改了它就能生效
  assert.equal(
    fs.existsSync(path.join(ROOT, "packages/server-core/.env.example")),
    false,
  );
});
