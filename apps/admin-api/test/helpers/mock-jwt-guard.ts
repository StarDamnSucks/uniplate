/**
 * 模拟 JWT 守卫 — 注入完整的测试用户到请求中
 *
 * 提供与生产环境 CurrentUser 接口一致的完整用户数据，
 * 确保 data-scope、OperationLogInterceptor 等组件可正常工作。
 *
 * controller、integration 与装配测试共享，确保权限守卫不阻塞测试请求。
 */
import { CanActivate, ExecutionContext } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";

/**
 * 测试用完整用户信息（与 CurrentUser 接口一致）
 */
export const TEST_USER = {
  id: "1",
  username: "admin",
  nickname: "系统管理员",
  userType: "admin",
  isAdmin: true,
  deptId: "1",
  roleIds: ["1"],
  status: 1,
};

export class MockJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    req.user = { ...TEST_USER };
    return true;
  }
}

export const MOCK_JWT_GUARD_PROVIDER = {
  provide: APP_GUARD,
  useClass: MockJwtGuard,
};
