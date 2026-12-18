/**
 * @file 控制器聚合模块
 *
 * 集中声明所有 HTTP 控制器：认证、健康检查与 5 个系统管理域。
 * 依赖的服务由 ServerCoreModule / SystemModule 提供。
 */

import { Module } from "@nestjs/common";
import { SystemModule } from "@uniplate/system-core";
import { MetricsModule } from "@/metrics/metrics.module";
import { AuthController } from "@/auth/auth.controller";
import { HealthController } from "@/health.controller";
import { HealthService } from "@/health.service";
import { MetricsController } from "@/metrics/metrics.controller";
import { SysUserController } from "@/system/user/sys-user.controller";
import { SysRoleController } from "@/system/role/sys-role.controller";
import { SysMenuController } from "@/system/menu/sys-menu.controller";
import { SysDeptController } from "@/system/dept/sys-dept.controller";
import { SysLogController } from "@/system/log/sys-log.controller";

@Module({
  // 模块作用域不会继承 AppModule 的 imports，控制器注入服务必须在此显式导入；
  // Prisma/Redis 模块是 @Global：生产由 AppModule 导入的 ServerCoreModule 提供，
  // 集成测试由 INFRA_MODULES 直接导入。
  // MetricsModule 只为 MetricsController 注入 MetricsService；AppModule 需要
  // MetricsMiddleware 时直接导入 MetricsModule，不要绕经本模块转导出。
  imports: [SystemModule, MetricsModule],
  // 健康检查服务只被 HealthController 使用，无需导出
  providers: [HealthService],
  controllers: [
    AuthController,
    HealthController,
    MetricsController,
    SysUserController,
    SysRoleController,
    SysMenuController,
    SysDeptController,
    SysLogController,
  ],
})
export class ControllersModule {}
