/**
 * @file Vitest 集成测试配置
 *
 * 本地：Testcontainers 自动启动 PostgreSQL 16 + Redis 7 容器，
 * 无需 Docker Compose，无需手动启动任何服务。
 * CI：设置 INTEGRATION_USE_SERVICE=1，复用 workflow service 容器与
 * migrate:deploy 建好的 schema（避免 Docker-in-Docker）。
 *
 * globalSetup: 启动容器（或校验 service 连接）
 * setupFiles: 读取连接信息并设置环境变量
 *
 * 命令：pnpm -F admin-api test:integration
 */

import { defineConfig } from "vitest/config";
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

export default defineConfig({
  // Vite 8.1+ 默认用 Oxc 转换，默认 target 会保留 legacy 装饰器语法，
  // 而 Node 运行时无法解析装饰器；这里显式开启 legacy 装饰器与元数据发射。
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  test: {
    globals: true,
    environment: "node",
    // globalSetup: 在 vitest 主进程中启动 Testcontainers（一次）
    globalSetup: ["./test/integration/helpers/testcontainers-setup.ts"],
    // setupFiles: 在每个 worker 中读取连接信息并设置环境变量；
    // openapi-contract-setup 注册 afterEach 钩子，断言运行时 OpenAPI 响应契约
    setupFiles: [
      "./test/integration-setup.ts",
      "./test/integration/helpers/openapi-contract-setup.ts",
    ],
    include: ["test/integration/**/*.spec.ts"],
    exclude: ["test/**/*.test.ts", "test/**/*.controller-spec.ts"],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    env: {
      JWT_SECRET: "test-secret-key",
      THROTTLE_ENABLED: "false",
      NODE_ENV: "test",
      ADMIN_IP_ALLOWLIST: "",
      // sys-log 集成用例按 7 天保留期构造 30 天前的日志
      LOG_RETENTION_DAYS: "7",
    },
    pool: "forks",
    // Vitest 4 移除了旧的单 fork 选项，用 maxWorkers 限制为单个 worker。
    maxWorkers: 1,
    // 多个 spec 共享同一个 Testcontainers 数据库，必须串行执行，
    // 否则 fixtures 的 resetDatabase 会与其它文件互相清库/抢 ID。
    fileParallelism: false,
    coverage: {
      provider: "v8",
      // 集成覆盖率单独输出，避免覆盖同包的单测覆盖率产物；
      // scripts/merge-coverage.mjs 会把两者合并到 coverage/merged/<包>/。
      reportsDirectory: "coverage-integration",
      reporter: ["text-summary", "json", "json-summary", "html"],
      // 集成测试通过源码别名直接加载 system-core / server-core 的源码文件，
      // 它们位于 admin-api 项目根之外，需要显式允许外部源码进入覆盖率。
      allowExternal: true,
      include: [
        "apps/admin-api/src/**/*.ts",
        "packages/system-core/src/**/*.ts",
        "packages/server-core/src/**/*.ts",
      ],
      /**
       * 集成专属排除项（显式清单）
       *
       * 与各包单测覆盖率保持同一统计口径：
       * - main.ts 是启动入口，集成测试通过 createIntegrationApp 直接组装模块，不会加载；
       * - 包公共出口 index.ts 仅 re-export，无运行时逻辑；
       * - __tests__ 是测试文件与辅助工具，不计入覆盖率；
       * - system-core 响应 DTO 为纯类型声明，沿用该包单测排除规则。
       */
      exclude: [
        "apps/admin-api/src/main.ts",
        "packages/*/src/index.ts",
        "packages/*/src/**/__tests__/**",
        "packages/system-core/src/**/dto/*-response.dto.ts",
      ],
    },
  },
  resolve: {
    alias: loadTsconfigAliases(new URL("./tsconfig.json", import.meta.url)),
  },
});
