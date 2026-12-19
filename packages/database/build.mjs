/**
 * @file 构建 seed 运行入口
 *
 * 把 seed.ts 及其业务依赖（契约、bcryptjs、ioredis）打成单个 CJS 文件，
 * 让 seed 镜像只保留 Node 与 Prisma 客户端/引擎，不再携带 ts-node、
 * typescript 与 Prisma CLI。`@prisma/client` 由生成的客户端在运行时解析，
 * 与 apps/admin-api 的 esbuild 构建保持同一策略。
 */
import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const packageRoot = dirname(fileURLToPath(import.meta.url));

// 避免 SOURCEMAP 开关切换后残留旧 map（与 admin-api 构建一致）。
rmSync(resolve(packageRoot, "dist"), { recursive: true, force: true });

await build({
  entryPoints: [resolve(packageRoot, "prisma/seed.ts")],
  outfile: resolve(packageRoot, "dist/seed.js"),
  bundle: true,
  platform: "node",
  target: "node26",
  format: "cjs",
  sourcemap: process.env.SOURCEMAP === "1",
  // Prisma 客户端由 prisma generate 生成到 node_modules，不能打进 bundle；
  // 其余依赖（含 workspace 源码包）全部内联，运行镜像无需 node_modules 树。
  external: ["@prisma/client", ".prisma"],
  tsconfig: resolve(packageRoot, "tsconfig.json"),
  logLevel: "info",
});
