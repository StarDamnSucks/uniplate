/**
 * @file 本地镜像冒烟脚本的静态检查
 *
 * 这个脚本要起真实容器，单测里不跑（需要 Docker、3-5 分钟）。但它有一条
 * 「一改就静默失效」的约定值得守住：
 *
 *  1. 默认 `CORS_ORIGIN` **不能**是回环地址——生产模式的环境变量校验会直接
 *     拒绝，脚本会永远失败；CI 里那个 docker-build 作业就是这么红了两个月的。
 *  2. 必须有 `trap ... EXIT`，否则中途失败会留下容器和网络占端口。
 *  3. 必须支持 `--no-build`，否则每次验证都要重跑几分钟的构建。
 *
 * 这些都不会让业务测试变红，只能靠本文件兜住。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../docker-smoke.sh", import.meta.url));
const source = fs.readFileSync(SCRIPT, "utf8");
const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

/**
 * 列出 pnpm-workspace.yaml 声明的 workspace 包目录
 *
 * 当前仓库只使用 `apps/*` / `packages/*` 形式；出现新形式时直接断言失败，
 * 避免测试静默漏检。
 *
 * @returns {string[]} 相对仓库根的包目录，例如 `packages/contracts`
 */
function listWorkspacePackageDirs() {
  const workspace = fs.readFileSync(
    path.join(ROOT, "pnpm-workspace.yaml"),
    "utf8",
  );
  const section = workspace.match(/^packages:\n((?:[ \t]+-[ \t]+.*\n)+)/m);
  assert.ok(section, "pnpm-workspace.yaml 应声明 packages 列表");

  const dirs = [];
  for (const match of section[1].matchAll(
    /^[ \t]+-[ \t]+["']?([^"'\s]+)["']?[ \t]*$/gm,
  )) {
    const pattern = match[1];
    assert.ok(
      pattern.endsWith("/*"),
      `测试辅助函数仅支持 <dir>/* 形式的 workspace 模式：${pattern}`,
    );
    const base = pattern.slice(0, -2);
    for (const entry of fs.readdirSync(path.join(ROOT, base), {
      withFileTypes: true,
    })) {
      if (
        entry.isDirectory() &&
        fs.existsSync(path.join(ROOT, base, entry.name, "package.json"))
      ) {
        dirs.push(`${base}/${entry.name}`);
      }
    }
  }
  return dirs.sort();
}

test("默认 CORS_ORIGIN 不是回环地址", () => {
  const matched = source.match(
    /^CORS_ORIGIN="\$\{SMOKE_CORS_ORIGIN:-([^}]*)\}"/m,
  );
  assert.ok(matched, "应能从脚本里解析出 CORS_ORIGIN 默认值");

  const origin = matched[1];
  assert.match(
    origin,
    /^https?:\/\/[^/]+$/,
    `默认值应是 scheme+host：${origin}`,
  );
  assert.doesNotMatch(
    origin,
    /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/,
    "生产模式下回环 Origin 会被 env.ts 拒绝，脚本必须给合法域名",
  );
});

test("失败路径清理容器：存在 EXIT trap", () => {
  assert.match(source, /^trap\s+cleanup\s+EXIT$/m);
});

test("默认数据库口令不是生产占位口令", () => {
  const matched = source.match(
    /^DB_PASSWORD="\$\{SMOKE_DB_PASSWORD:-([^}]*)\}"/m,
  );
  assert.ok(matched, "应能从脚本里解析出 DB_PASSWORD 默认值");

  const password = matched[1].toLowerCase();
  assert.doesNotMatch(password, /^(password|secret|admin|123456|postgres)$/);
  assert.doesNotMatch(
    password,
    /(change-me|changeme|placeholder|your-password|example)/,
  );
});

test("支持 --no-build 复用本地镜像", () => {
  assert.match(source, /--no-build/);
  assert.match(source, /docker image inspect/);
});

test("Dockerfile.api 与 Dockerfile.web 都在 install 前拷贝 Prisma schema", () => {
  for (const file of ["Dockerfile.api", "Dockerfile.web"]) {
    const dockerfile = fs.readFileSync(
      new URL(`../../docker/${file}`, import.meta.url),
      "utf8",
    );
    const lines = dockerfile.split("\n");
    const copyLine = lines.findIndex((line) =>
      /^COPY\s+packages\/database\/prisma\/schema\.prisma\s+\.\/packages\/database\/prisma\/schema\.prisma\s*$/.test(
        line,
      ),
    );
    const installLine = lines.findIndex((line) =>
      /^RUN\s+pnpm install --frozen-lockfile\s*$/.test(line),
    );

    assert.ok(copyLine >= 0, `${file} 必须在 install 前拷贝 schema.prisma`);
    assert.ok(
      installLine >= 0,
      `${file} 应执行 pnpm install --frozen-lockfile`,
    );
    assert.ok(
      copyLine < installLine,
      `${file} 的 schema 拷贝必须早于 pnpm install`,
    );
  }
});

test("Dockerfile.api 与 Dockerfile.web 在 install 前拷贝 prepare 钩子脚本", () => {
  for (const file of ["Dockerfile.api", "Dockerfile.web"]) {
    const dockerfile = fs.readFileSync(
      new URL(`../../docker/${file}`, import.meta.url),
      "utf8",
    );
    const lines = dockerfile.split("\n");
    const installLine = lines.findIndex((line) =>
      /^RUN\s+pnpm install --frozen-lockfile\s*$/.test(line),
    );
    assert.ok(
      installLine >= 0,
      `${file} 应执行 pnpm install --frozen-lockfile`,
    );

    // 根 prepare 在 install 阶段执行；脚本缺失会让镜像构建直接失败。
    for (const scriptPath of [
      "scripts/install-git-hooks.mjs",
      "scripts/lib/repo.mjs",
    ]) {
      const copyLine = lines.findIndex((line) =>
        line.startsWith(`COPY ${scriptPath} `),
      );
      assert.ok(
        copyLine >= 0,
        `${file} 必须在 install 前拷贝 ${scriptPath}`,
      );
      assert.ok(
        copyLine < installLine,
        `${file} 的 ${scriptPath} 拷贝必须早于 pnpm install`,
      );
    }
  }
});

test("Dockerfile.api 与 Dockerfile.web 在 install 前拷贝全部 workspace 包清单", () => {
  const packageDirs = listWorkspacePackageDirs();
  assert.ok(
    packageDirs.includes("packages/contracts"),
    "workspace 应包含 packages/contracts",
  );

  for (const file of ["Dockerfile.api", "Dockerfile.web"]) {
    const dockerfile = fs.readFileSync(
      new URL(`../../docker/${file}`, import.meta.url),
      "utf8",
    );
    const lines = dockerfile.split("\n");
    const installLine = lines.findIndex((line) =>
      /^RUN\s+pnpm install --frozen-lockfile\s*$/.test(line),
    );
    assert.ok(
      installLine >= 0,
      `${file} 应执行 pnpm install --frozen-lockfile`,
    );

    const copied = new Set();
    for (const line of lines.slice(0, installLine)) {
      const matched = line.match(
        /^COPY\s+(\S+)\/package\.json\s+\.\/\1\/package\.json\s*$/,
      );
      if (matched) copied.add(matched[1]);
    }
    for (const dir of packageDirs) {
      assert.ok(
        copied.has(dir),
        `${file} 必须在 install 前拷贝 ${dir}/package.json`,
      );
    }
  }
});

test("冒烟脚本同时构建并探活 API 与 web 镜像", () => {
  assert.match(source, /docker build -f docker\/Dockerfile\.api/);
  assert.match(source, /docker build -f docker\/Dockerfile\.web/);
  assert.match(source, /docker image inspect "\$tag"/);
  for (const tag of ["$IMAGE", "$WEB_TAG", "$MIGRATE_TAG", "$SEED_TAG"]) {
    assert.ok(
      source.includes(`"${tag}"`),
      `--no-build 分支应检查并复用 ${tag}`,
    );
  }
  // 失败清理必须覆盖 web 容器，否则中途失败会占端口
  assert.match(source, /docker rm -f[^\n]*"\$WEB_NAME"/);
  // 启动 web 容器并把 nginx 端口映射到宿主机回环地址
  assert.match(source, /docker run -d --name "\$WEB_NAME"/);
  assert.match(source, /-p "127\.0\.0\.1:\$\{WEB_PORT\}:8080"/);
  // 必须真的探测 web 镜像返回的页面
  assert.match(source, /curl -fsS "http:\/\/127\.0\.0\.1:\$\{WEB_PORT\}\//);
});

test("web 与带 api-blue/api-green 网络别名的 API 容器处于同一网络", () => {
  // nginx 启动时会解析 upstream 的两个槽位名，缺任一别名会直接 emerg 退出
  assert.match(
    source,
    /docker run -d --name "\$API_NAME"[^\n]*--network-alias api-blue --network-alias api-green/,
  );
  assert.match(
    source,
    /docker run -d --name "\$WEB_NAME"[^\n]*--network "\$NETWORK"/,
  );
});

test("bash 语法检查通过", () => {
  const result = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("脚本可执行且登记了 pnpm 别名", () => {
  const mode = fs.statSync(SCRIPT).mode;
  assert.ok(mode & 0o111, "脚本需要可执行位");

  const pkg = JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(SCRIPT), "..", "package.json"),
      "utf8",
    ),
  );
  assert.equal(pkg.scripts["check:docker"], "bash scripts/docker-smoke.sh");
});

/**
 * 把 Dockerfile 拆成 stage 映射（键为 stage 名，值为该 stage 的指令文本）。
 * 仅用于下面的静态约束断言，不依赖 Dockerfile 解析库。
 *
 * @param {string} dockerfile
 * @returns {{ order: string[], stages: Record<string, string> }}
 */
function parseDockerStages(dockerfile) {
  const chunks = dockerfile.split(/^FROM\s+/m).slice(1);
  const order = [];
  const stages = {};
  for (const chunk of chunks) {
    const body = `FROM ${chunk}`;
    const name = body.match(/^FROM\s+\S+\s+AS\s+(\w+)/m)?.[1];
    assert.ok(name, "每个 stage 都必须显式命名");
    order.push(name);
    stages[name] = body;
  }
  return { order, stages };
}

test("API/seed 运行镜像只复制最小运行目录，不整体拷贝 node_modules 或复用 builder", () => {
  const dockerfile = fs.readFileSync(
    new URL("../../docker/Dockerfile.api", import.meta.url),
    "utf8",
  );
  const { order, stages } = parseDockerStages(dockerfile);

  // 默认 target（最后一个 stage）必须是 API runner，否则 compose 的 api 服务会构建错镜像
  assert.equal(order.at(-1), "runner");
  for (const name of ["runner", "seed"]) {
    const stage = stages[name];
    assert.ok(stage, `Dockerfile.api 缺少 ${name} stage`);
    assert.doesNotMatch(
      stage.slice(0, stage.indexOf("\n")),
      /\bbuilder\b/i,
      `${name} 不能 FROM builder（会继承完整依赖层）`,
    );
    assert.doesNotMatch(
      stage,
      /COPY\s+--from=\w+\s+\/app\/node_modules(\s|\.)/,
      `${name} 不能整体复制 /app/node_modules`,
    );
    assert.doesNotMatch(stage, /\/app\/node_modules\/\.pnpm/);
    assert.doesNotMatch(stage, /\bpnpm install\b/);
    assert.match(
      stage,
      /COPY --from=builder \/runtime\/node_modules \.\/node_modules/,
      `${name} 应只复制 Prisma 最小运行目录`,
    );
  }
  assert.match(stages.runner, /COPY --from=builder \/runtime\/apps\/admin-api/);
  assert.match(
    stages.seed,
    /COPY --from=builder \/runtime\/packages\/database\/dist\/seed\.js/,
  );
  assert.match(stages.migrate, /COPY --from=builder \/migrate \/app\/packages\/database/);
  assert.match(
    stages.migrate,
    /CMD \["node", "packages\/database\/scripts\/migrate\.mjs"\]/,
  );
});

test("compose 的 migrate/seed 使用专用 target，seed 不再依赖 ts-node", () => {
  const compose = fs.readFileSync(
    new URL("../../docker-compose.prod.yml", import.meta.url),
    "utf8",
  );
  const migrateBlock = compose.slice(
    compose.indexOf("\n  migrate:\n"),
    compose.indexOf("\n  seed:\n"),
  );
  assert.match(migrateBlock, /\n\s+target:\s*migrate\b/);
  assert.doesNotMatch(
    migrateBlock.slice(0, migrateBlock.indexOf("environment:")),
    /target:\s*(runner|seed)\b/,
  );

  const seedBlock = compose.slice(
    compose.indexOf("\n  seed:\n"),
    compose.indexOf("\n  api:\n"),
  );
  assert.match(seedBlock, /\n\s+target:\s*seed\b/);
  assert.match(seedBlock, /command:\s*\["node",\s*"packages\/database\/dist\/seed\.js"\]/);
  assert.doesNotMatch(seedBlock, /ts-node|TS_NODE_/);
});

test("冒烟脚本构建并实际执行 migrate 与 seed，且校验镜像体积上限", () => {
  assert.match(source, /--target migrate\s+-t "\$MIGRATE_TAG"/);
  assert.match(source, /--target seed\s+-t "\$SEED_TAG"/);
  assert.match(source, /"\$MIGRATE_TAG" \\\n\s+node packages\/database\/scripts\/migrate\.mjs/);
  assert.match(source, /docker run --rm --network "\$NETWORK"[\s\S]*?SEED_ALLOW_DESTRUCTIVE=true[\s\S]*?"\$SEED_TAG"/);
  assert.match(source, /SMOKE_API_MAX_MB:-400/);
  assert.match(source, /SMOKE_SEED_MAX_MB:-400/);
  // 必须真的用 Prisma 查询一次数据库，避免只起进程却漏掉引擎/入口文件
  assert.match(source, /require\("@prisma\/client"\)/);
  assert.match(source, /SELECT 1/);
});

test("API 镜像 HEALTHCHECK 只探活 /health/live，不把依赖故障当作进程死亡", () => {
  const dockerfile = fs.readFileSync(
    new URL("../../docker/Dockerfile.api", import.meta.url),
    "utf8",
  );
  const lines = dockerfile.split("\n");
  const healthcheckLine = lines.findIndex((line) =>
    /^HEALTHCHECK\s/.test(line),
  );
  assert.ok(healthcheckLine >= 0, "Dockerfile.api 必须保留 HEALTHCHECK");
  const instruction = lines
    .slice(healthcheckLine, healthcheckLine + 2)
    .join("\n");
  assert.match(instruction, /\/health\/live/);
  assert.doesNotMatch(instruction, /\/health\/ready|\/health['"]/);
});

test("冒烟脚本用 /health/ready 验证镜像就绪，而非只检查进程存活", () => {
  assert.match(
    source,
    /curl -fsS "http:\/\/127\.0\.0\.1:\$\{PORT\}\/health\/ready"/,
  );
  assert.match(source, /等待 http:\/\/127\.0\.0\.1:\$\{PORT\}\/health\/ready/);
});
