/**
 * @file 控制器聚合模块
 *
 * 只负责把各领域控制器模块聚合到 HTTP 层：认证、健康检查、指标与 5 个
 * 系统管理域。每个控制器模块各自显式导入所属领域模块，本模块不再导入
 * SystemModule（它导出全部领域，会抹平控制器模块的依赖边界）。
 */

import { Module } from "@nestjs/common";
import { AuthControllerModule } from "@/auth/auth-controller.module";
import { HealthModule } from "@/health.module";
import { MetricsModule } from "@/metrics/metrics.module";
import { SysUserControllerModule } from "@/system/user/sys-user-controller.module";
import { SysRoleControllerModule } from "@/system/role/sys-role-controller.module";
import { SysMenuControllerModule } from "@/system/menu/sys-menu-controller.module";
import { SysDeptControllerModule } from "@/system/dept/sys-dept-controller.module";
import { SysLogControllerModule } from "@/system/log/sys-log-controller.module";
import { SysFeatureFlagControllerModule } from "@/system/feature-flag/sys-feature-flag-controller.module";

@Module({
  imports: [
    AuthControllerModule,
    HealthModule,
    MetricsModule,
    SysUserControllerModule,
    SysRoleControllerModule,
    SysMenuControllerModule,
    SysDeptControllerModule,
    SysLogControllerModule,
    SysFeatureFlagControllerModule,
  ],
})
export class ControllersModule {}
