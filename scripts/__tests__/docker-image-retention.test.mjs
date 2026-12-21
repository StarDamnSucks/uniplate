/**
 * @file 发布镜像 tag 与保留策略的契约测试
 *
 * 发布与回滚依赖三件「一改就静默失效」的事，单测不启动 Docker：
 *  1. compose 的 api/web/migrate/seed 必须共用同一个 `IMAGE_TAG` 变量，
 *     否则回滚时只有部分服务切换版本；
 *  2. 保留策略只清理符合发布规则的旧 tag，最近 N 个 / latest / 临时 tag /
 *     仍在被容器引用的镜像都不能被误删；
 *  3. README 链接到发布 runbook，环境模板包含 IMAGE_TAG 键。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_KEEP_TAGS,
  RELEASE_REPOSITORIES,
  RELEASE_TAG_PATTERN,
  assertKeepCount,
  selectTagsToPrune,
} from "../lib/docker-image-tags.mjs";
import { parseCli } from "../docker-image-retention.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const SCRIPT = path.join(ROOT, "scripts/docker-image-retention.mjs");

/** 读取仓库文件 */
function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

/** 取出 compose 中某个服务的缩进块（到下一个顶层服务或顶层键为止） */
function serviceBlock(compose, name) {
  const marker = `\n  ${name}:\n`;
  const start = compose.indexOf(marker);
  assert.ok(start >= 0, `docker-compose.prod.yml 缺少服务 ${name}`);
  const rest = compose.slice(start + marker.length);
  const next = rest.search(/\n(?: {2}[A-Za-z0-9_-]+:|\S)/);
  return next === -1 ? rest : rest.slice(0, next);
}

/** 生成一条本地镜像记录 */
function image(repository, tag, createdAt, id = `sha256:${tag}`) {
  return { repository, tag, id, createdAt };
}

test("compose 的本地构建服务共用 IMAGE_TAG，默认回退 latest", () => {
  const compose = read("docker-compose.prod.yml");
  const direct = {
    web: "uniplate-admin-web",
    migrate: "uniplate-admin-api-migrate",
    seed: "uniplate-admin-api-seed",
  };
  for (const [serviceName, repository] of Object.entries(direct)) {
    const block = serviceBlock(compose, serviceName);
    assert.match(
      block,
      new RegExp(`^\\s+image: ${repository}:\\$\\{IMAGE_TAG:-latest\\}$`, "m"),
      `${serviceName} 必须使用 ${repository}:\${IMAGE_TAG:-latest}`,
    );
    assert.match(block, /^\s+build:/m, `${serviceName} 仍应支持本地构建`);
  }

  // API 为双槽位（#358）：api-blue / api-green 通过锚点共享同一镜像与构建配置，
  // 槽位本身只需合并 *api-common，不再各自写 image/build。
  const anchorStart = compose.indexOf("\nx-api-common: &api-common\n");
  assert.ok(anchorStart >= 0, "docker-compose.prod.yml 缺少 x-api-common 锚点");
  const anchor = compose.slice(
    anchorStart,
    compose.indexOf("\nservices:\n", anchorStart),
  );
  assert.match(
    anchor,
    /^\s+image: uniplate-admin-api:\$\{IMAGE_TAG:-latest\}$/m,
    "API 锚点必须使用 uniplate-admin-api:${IMAGE_TAG:-latest}",
  );
  assert.match(anchor, /^\s+build:/m, "API 锚点仍应支持本地构建");
  for (const slot of ["api-blue", "api-green"]) {
    const block = serviceBlock(compose, slot);
    assert.match(
      block,
      /^\s+<<: \*api-common$/m,
      `${slot} 必须通过 *api-common 共享 IMAGE_TAG 镜像与构建配置`,
    );
  }

  // 旧写法（无 tag）不能残留：否则未设 IMAGE_TAG 时会出现 latest 与非 latest 混用
  for (const repository of [
    "uniplate-admin-api",
    "uniplate-admin-web",
    "uniplate-admin-api-migrate",
    "uniplate-admin-api-seed",
  ]) {
    assert.doesNotMatch(
      compose,
      new RegExp(`^\\s+image: ${repository}\\s*$`, "m"),
      `${repository} 的 image 必须显式带 IMAGE_TAG 标签`,
    );
  }
});

test("环境模板暴露 IMAGE_TAG，prod 与 staging 保持一致", () => {
  for (const file of [".env.prod.example", ".env.staging.example"]) {
    const keys = read(file)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .map((line) => line.slice(0, line.indexOf("=")));
    assert.ok(keys.includes("IMAGE_TAG"), `${file} 应包含 IMAGE_TAG 键`);
  }
});

test("每个仓库按创建时间保留最近 N 个发布 tag，互不影响", () => {
  const images = [
    image("uniplate-admin-api", "aaaaaaaaaaa1", 1000),
    image("uniplate-admin-api", "aaaaaaaaaaa2", 2000),
    image("uniplate-admin-api", "aaaaaaaaaaa3", 3000),
    image("uniplate-admin-api", "aaaaaaaaaaa4", 4000),
    image("uniplate-admin-web", "bbbbbbbbbbb1", 1000),
    image("uniplate-admin-web", "bbbbbbbbbbb2", 2000),
  ];
  const { prune, kept, skippedInUse } = selectTagsToPrune(images, { keep: 3 });
  assert.deepEqual(
    kept.map((item) => `${item.repository}:${item.tag}`).sort(),
    [
      "uniplate-admin-api:aaaaaaaaaaa2",
      "uniplate-admin-api:aaaaaaaaaaa3",
      "uniplate-admin-api:aaaaaaaaaaa4",
      "uniplate-admin-web:bbbbbbbbbbb1",
      "uniplate-admin-web:bbbbbbbbbbb2",
    ],
  );
  assert.deepEqual(
    prune.map((item) => `${item.repository}:${item.tag}`),
    ["uniplate-admin-api:aaaaaaaaaaa1"],
  );
  assert.deepEqual(skippedInUse, []);
});

test("latest、smoke 等非发布 tag 与其他仓库不参与清理", () => {
  const images = [
    image("uniplate-admin-api", "latest", 9999),
    image("uniplate-admin-api", "smoke", 9998),
    image("uniplate-admin-api", "298-slim", 9997),
    image("uniplate-admin-api", "node26-verify", 9996),
    image("uniplate-admin-api", "deadbeef0001", 1000),
    image("uniplate-admin-api", "deadbeef0002", 2000),
    image("other-project", "deadbeef0001", 500),
  ];
  for (const tag of ["latest", "smoke", "298-slim", "node26-verify", "deadbe"]) {
    assert.equal(RELEASE_TAG_PATTERN.test(tag), false, `${tag} 不应算发布 tag`);
  }
  for (const tag of ["deadbeef", "deadbeef0001", "20261221-deadbeef0001"]) {
    assert.equal(RELEASE_TAG_PATTERN.test(tag), true, `${tag} 应算发布 tag`);
  }
  const { prune, kept } = selectTagsToPrune(images, { keep: 1 });
  assert.deepEqual(
    kept.map((item) => item.tag),
    ["deadbeef0002"],
  );
  assert.deepEqual(prune, [image("uniplate-admin-api", "deadbeef0001", 1000)]);
});

test("仍在被容器引用的旧镜像不删除，最近 N 个内的在用镜像照常保留", () => {
  const images = [
    image("uniplate-admin-api", "deadbeef0001", 1000, "sha256:old"),
    image("uniplate-admin-api", "deadbeef0002", 2000, "sha256:middle"),
    image("uniplate-admin-api", "deadbeef0003", 3000, "sha256:new"),
    image("uniplate-admin-api", "deadbeef0004", 4000, "sha256:newest"),
  ];
  const { prune, kept, skippedInUse } = selectTagsToPrune(images, {
    keep: 3,
    protectedImageIds: new Set(["sha256:old", "sha256:new"]),
  });
  assert.deepEqual(
    kept.map((item) => item.tag),
    ["deadbeef0002", "deadbeef0003", "deadbeef0004"],
  );
  // deadbeef0001 超出保留窗口但在用 → 跳过而不是删除
  assert.deepEqual(prune, []);
  assert.deepEqual(
    skippedInUse.map((item) => item.tag),
    ["deadbeef0001"],
  );
});

test("创建时间支持 Date / ISO 字符串，同一时间戳按 tag 名倒序保持稳定", () => {
  const images = [
    image("uniplate-admin-api", "deadbeef0001", new Date("2026-12-21T01:00:00Z")),
    image("uniplate-admin-api", "deadbeef0002", "2026-12-21T02:00:00Z"),
    image("uniplate-admin-api", "deadbeef0003", "2026-12-21T03:00:00Z"),
    image("uniplate-admin-api", "deadbeef0004", "2026-12-21T03:00:00Z"),
  ];
  const { prune, kept } = selectTagsToPrune(images, { keep: 2 });
  // 保留的是创建时间最新的 0004 与 0003；输出按仓库/tag 排序保证稳定
  assert.deepEqual(
    kept.map((item) => item.tag),
    ["deadbeef0003", "deadbeef0004"],
  );
  assert.deepEqual(
    prune.map((item) => item.tag),
    ["deadbeef0001", "deadbeef0002"],
  );
});

test("保留数量校验拒绝 0、负数、小数与非数字", () => {
  assert.equal(assertKeepCount("5"), 5);
  for (const value of [0, -1, 1.5, "abc", "", null, undefined, NaN]) {
    assert.throws(() => assertKeepCount(value), /正整数/);
  }
});

test("CLI 默认 dry-run 与默认保留数，--apply 才执行删除；帮助与非法参数不触碰 Docker", () => {
  assert.deepEqual(parseCli([]), { apply: false, keep: DEFAULT_KEEP_TAGS, help: false });
  assert.deepEqual(parseCli(["--apply", "--keep", "5"]), {
    apply: true,
    keep: 5,
    help: false,
  });
  assert.deepEqual(parseCli(["--dry-run"]), {
    apply: false,
    keep: DEFAULT_KEEP_TAGS,
    help: false,
  });
  assert.throws(() => parseCli(["--keep", "0"]), /正整数/);

  const help = spawnSync(process.execPath, [SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--apply/);
  assert.match(help.stdout, /--keep/);

  const invalid = spawnSync(process.execPath, [SCRIPT, "--keep", "0"], {
    encoding: "utf8",
  });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /正整数/);

  const source = fs.readFileSync(SCRIPT, "utf8");
  // 清理绝不能强制删除：只允许 docker image rm <repo>:<tag>
  assert.doesNotMatch(source, /["']-f["']|["']--force["']/);
  assert.match(source, /docker\(\["image", "rm", ref\]\)/);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["docker:prune"], "node scripts/docker-image-retention.mjs");
});

test("README 链接发布 runbook，runbook 覆盖发布、回滚与保留约定", () => {
  const readme = read("README.md");
  assert.match(readme, /docs\/database\/release-runbook\.md/);
  const runbook = read("docs/database/release-runbook.md");
  for (const keyword of [
    "IMAGE_TAG",
    "--no-build",
    "/health/live",
    "/health/ready",
    "pnpm docker:prune",
    "前向修复",
    "回滚",
    "迁移不可逆",
    "preflight",
  ]) {
    assert.ok(
      runbook.includes(keyword),
      `release-runbook.md 应覆盖「${keyword}」`,
    );
  }
  // 仓库实际使用的四个本地镜像仓库都要在 runbook 里点名
  for (const repository of RELEASE_REPOSITORIES) {
    assert.ok(
      runbook.includes(repository),
      `release-runbook.md 应说明 ${repository} 的 tag 约定`,
    );
  }
});
