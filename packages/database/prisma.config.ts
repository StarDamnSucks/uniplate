/**
 * @file Prisma CLI 配置，替代已废弃的 package.json#prisma 字段。
 *
 * 使用 prisma.config.ts 后 Prisma 不再自动加载 .env 文件，这里用 dotenv
 * 显式加载当前工作目录下的 .env。dotenv 不会覆盖已注入的环境变量，
 * 因此 CI 与生产 compose 显式传入的 DATABASE_URL 仍然优先。
 */
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    // `prisma db seed` 的执行入口，原先写在 package.json 的 prisma.seed
    seed: "ts-node prisma/seed.ts",
  },
});
