import { rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { transform } from "@swc/core";
import { build } from "esbuild";

const swcDecorators = {
  name: "swc-decorators",
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const { code } = await transform(source, {
        filename: args.path,
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: "es2022",
        },
        module: { type: "es6" },
      });
      return { contents: code, loader: "js", resolveDir: dirname(args.path) };
    });
  },
};

// esbuild 不删除旧产物（如 sourcemap）；先清空 dist，避免普通构建残留 map。
rmSync("dist", { recursive: true, force: true });

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node26",
  format: "cjs",
  outfile: "dist/main.js",
  // 生产镜像拷贝整个 dist：带 sourcemap 会把源码随镜像一起发布，
  // 体积也接近翻倍（8 MB + 13 MB map）。需要排障时用 SOURCEMAP=1 单独构建。
  sourcemap: process.env.SOURCEMAP === "1",
  // esbuild 的 CJS 产物里 import.meta.url 为空，@nestjs/swagger 12 的
  // swagger-ui.js 在顶层用 createRequire(import.meta.url) 会直接抛错。
  define: {
    "import.meta.url": "__filename",
  },
  external: [
    "@prisma/client",
    ".prisma",
    "@nestjs/microservices",
    "@nestjs/microservices/*",
    "@nestjs/websockets",
    "@nestjs/websockets/*",
    // @nestjs/swagger 12 在 Fastify 适配器分支里动态 import，本项目只用 Express，
    // 保持外部 require 即可，避免 esbuild 因未安装 @fastify/static 而构建失败。
    "@fastify/static",
    "class-transformer/storage",
    // 必须保持外部 require，OpenTelemetry 的 require-in-the-middle
    // 才能在模块加载时 patch express / ioredis；真实实现由下方 vendor
    // 单文件提供（不在运行时镜像里额外安装 node_modules）。
    "express",
    "ioredis",
  ],
  tsconfig: "tsconfig.json",
  plugins: [swcDecorators],
  logLevel: "info",
});

/**
 * 把被插桩的第三方包打成独立 vendor 文件，并生成 dist/node_modules 下的
 * require 垫片：
 * - 主 bundle 里 require("express") / require("ioredis") 经 Node 解析到垫片；
 * - require-in-the-middle 钩子看到标准包名后才能完成插桩；
 * - 运行时镜像仍只需拷贝 dist，不必带上完整 node_modules。
 */
async function buildInstrumentedVendor(specifier, resolveDir) {
  const requireFrom = createRequire(join(resolveDir, "package.json"));
  const entryFile = requireFrom.resolve(specifier);

  // 从入口文件向上找最近 package.json 获取版本号，供插桩版本范围校验
  let pkgDir = dirname(entryFile);
  let version = "0.0.0";
  for (;;) {
    try {
      const pkg = JSON.parse(
        await readFile(join(pkgDir, "package.json"), "utf8"),
      );
      if (pkg.name === specifier) {
        version = pkg.version;
        break;
      }
    } catch {
      // 继续向上查找
    }
    const parent = dirname(pkgDir);
    if (parent === pkgDir) break;
    pkgDir = parent;
  }

  const vendorOut = `dist/vendor/${specifier}.cjs`;
  await build({
    stdin: {
      contents: `module.exports = require(${JSON.stringify(specifier)});`,
      resolveDir,
      loader: "js",
    },
    bundle: true,
    platform: "node",
    target: "node26",
    format: "cjs",
    outfile: vendorOut,
    tsconfig: "tsconfig.json",
    logLevel: "info",
  });

  const shimDir = `dist/node_modules/${specifier}`;
  await mkdir(shimDir, { recursive: true });
  await writeFile(
    `${shimDir}/index.js`,
    `module.exports = require(${JSON.stringify(`../../vendor/${specifier}.cjs`)});\n`,
  );
  await writeFile(
    `${shimDir}/package.json`,
    `${JSON.stringify({ name: specifier, version, main: "index.js" }, null, 2)}\n`,
  );
}

await buildInstrumentedVendor("express", resolve("."));
await buildInstrumentedVendor("ioredis", resolve("../../packages/server-core"));
