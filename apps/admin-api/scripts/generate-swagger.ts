/**
 * @file OpenAPI 文档生成脚本
 *
 * 以非监听模式启动 Nest 应用，导出 Swagger 文档到仓库根目录的
 * `api-swagger.json`，供前端生成请求类型和 CI 契约检查使用。
 *
 * 运行前需确保 `apps/admin-api/.env` 存在，且 PostgreSQL/Redis 可用。
 */

import * as path from "node:path";
import { writeFile } from "node:fs/promises";
import * as dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../.env") });

/** app.close() 的最长等待时间（毫秒） */
const CLOSE_TIMEOUT_MS = 5_000;

async function generateSwagger() {
  const { NestFactory } = await import("@nestjs/core");
  const { SwaggerModule, DocumentBuilder } = await import("@nestjs/swagger");
  const { AppModule } = await import("../src/app.module");
  const { validateEnv } = await import("../src/config/env");

  validateEnv();

  const app = await NestFactory.create(AppModule, { logger: false });

  try {
    const config = new DocumentBuilder()
      .setTitle("Admin API")
      .setVersion("1.0")
      .addBearerAuth(
        { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        "access-token",
      )
      .build();

    const document = SwaggerModule.createDocument(app, config);
    const outputPath = path.resolve(__dirname, "../../../api-swagger.json");

    await writeFile(
      outputPath,
      `${JSON.stringify(document, null, 2)}\n`,
      "utf8",
    );

    console.log(`OpenAPI 文档已生成: ${outputPath}`);
  } finally {
    // 文档已落盘；app.close() 在 Redis/Prisma 连接未完全释放时可能挂起，
    // 这里加超时兜底，避免脚本（及 CI job）卡住
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS)),
    ]);
  }
}

generateSwagger()
  .then(() => {
    // 连接句柄可能仍让事件循环存活，显式退出保证脚本可结束
    process.exit(0);
  })
  .catch((error) => {
    console.error(
      "OpenAPI 文档生成失败:",
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  });
