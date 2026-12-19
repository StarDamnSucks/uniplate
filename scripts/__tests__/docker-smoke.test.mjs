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

test("冒烟脚本同时构建并探活 API 与 web 镜像", () => {
  assert.match(source, /docker build -f docker\/Dockerfile\.api/);
  assert.match(source, /docker build -f docker\/Dockerfile\.web/);
  assert.match(source, /docker image inspect "\$WEB_TAG"/);
  // 失败清理必须覆盖 web 容器，否则中途失败会占端口
  assert.match(source, /docker rm -f[^\n]*"\$WEB_NAME"/);
  // 启动 web 容器并把 nginx 端口映射到宿主机回环地址
  assert.match(source, /docker run -d --name "\$WEB_NAME"/);
  assert.match(source, /-p "127\.0\.0\.1:\$\{WEB_PORT\}:8080"/);
  // 必须真的探测 web 镜像返回的页面
  assert.match(source, /curl -fsS "http:\/\/127\.0\.0\.1:\$\{WEB_PORT\}\//);
});

test("web 与带 api 网络别名的 API 容器处于同一网络", () => {
  // nginx 启动时会解析 upstream `api`，缺别名会直接 emerg 退出
  assert.match(
    source,
    /docker run -d --name "\$API_NAME"[^\n]*--network-alias api/,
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
