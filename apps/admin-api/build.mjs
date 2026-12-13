import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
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
  target: "node22",
  format: "cjs",
  outfile: "dist/main.js",
  // 生产镜像拷贝整个 dist：带 sourcemap 会把源码随镜像一起发布，
  // 体积也接近翻倍（8 MB + 13 MB map）。需要排障时用 SOURCEMAP=1 单独构建。
  sourcemap: process.env.SOURCEMAP === "1",
  external: [
    "@prisma/client",
    ".prisma",
    "@nestjs/microservices",
    "@nestjs/microservices/*",
    "@nestjs/websockets",
    "@nestjs/websockets/*",
    "class-transformer/storage",
  ],
  tsconfig: "tsconfig.json",
  plugins: [swcDecorators],
  logLevel: "info",
});
