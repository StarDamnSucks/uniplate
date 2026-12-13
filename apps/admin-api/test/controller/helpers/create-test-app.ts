/**
 * @file 共享测试 App 构建器
 *
 * 创建 NestJS 测试应用，复用 server-core 的 CORE_GLOBAL_PROVIDERS，
 * 与生产环境使用同一份全局组件装配：
 * - ValidationPipe（含 whitelist + forbidNonWhitelisted）
 * - ResponseTransformInterceptor（统一响应格式）
 * - RequestContextInterceptor（注入 AsyncLocalStorage 上下文）
 * - AllExceptionsFilter（统一异常格式）
 * - MockJwtGuard（注入测试用户）
 *
 * 使用此工具可确保测试环境与生产环境的行为一致，
 * 避免因中间件配置差异导致的"测试通过、实际出错"问题。
 */

import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import { CORE_GLOBAL_PROVIDERS } from "@uniplate/server-core";
import { MOCK_JWT_GUARD_PROVIDER } from "../../helpers/mock-jwt-guard";

/** 创建测试应用的选项 */
export interface CreateTestAppOptions {
  /** 控制器列表 */
  controllers: any[];
  /** 提供者列表（通常为 mock 服务） */
  providers?: any[];
  /** 导入的模块列表 */
  imports?: any[];
}

/**
 * 创建标准化的 NestJS 测试应用
 *
 * 所有 controller 契约测试应用此函数创建应用，保证中间件栈与生产环境一致。
 * 测试只提供 Controller 和 mock Service，认证守卫统一由 MockJwtGuard 模拟。
 *
 * 注意：本 helper **不安装** PermissionsGuard / MustChangePasswordGuard，
 * 因此只适合验证路由、DTO 与响应契约。需要覆盖真实鉴权链的用例请使用
 * `test/integration/helpers/integration-app.ts` 的 `realPermissions: true`。
 *
 * @param options - 创建选项
 * @returns 初始化后的 INestApplication 实例
 *
 * @example
 * ```typescript
 * const app = await createTestApp({
 *   controllers: [SysUserController],
 *   providers: [{ provide: SysUserService, useValue: mockService }],
 * });
 * ```
 */
export async function createTestApp(
  options: CreateTestAppOptions,
): Promise<INestApplication> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    controllers: options.controllers,
    providers: [
      ...CORE_GLOBAL_PROVIDERS,
      ...(options.providers || []),
      MOCK_JWT_GUARD_PROVIDER,
    ],
    imports: options.imports || [],
  }).compile();

  const app = moduleFixture.createNestApplication();

  await app.init();
  // 固定监听生命周期：避免 supertest 在每次请求时启停同一 HTTP server，
  // 导致 keep-alive 连接复用已关闭的 socket（偶发 socket hang up / 404）。
  await app.listen(0);
  return app;
}
