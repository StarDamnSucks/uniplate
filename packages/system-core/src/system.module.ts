/**
 * @file 系统管理聚合模块
 *
 * 按领域拆分为独立模块后在此聚合，对外仍以 SystemModule 作为统一入口。
 * 每个领域模块只导出自己域内的 Service，并显式导入 ServerCoreModule；
 * 本模块只做业务聚合，不直接声明基础设施依赖，也不导出 ServerCoreModule。
 */

import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { RbacModule } from "./rbac/rbac.module";
import { SysUserModule } from "./user/sys-user.module";
import { SysRoleModule } from "./role/sys-role.module";
import { SysMenuModule } from "./menu/sys-menu.module";
import { SysDeptModule } from "./dept/sys-dept.module";
import { SysLogModule } from "./log/sys-log.module";
import { SysFeatureFlagModule } from "./feature-flag/sys-feature-flag.module";

@Module({
  imports: [
    RbacModule,
    AuthModule,
    SysUserModule,
    SysRoleModule,
    SysMenuModule,
    SysDeptModule,
    SysLogModule,
    SysFeatureFlagModule,
  ],
  exports: [
    RbacModule,
    AuthModule,
    SysUserModule,
    SysRoleModule,
    SysMenuModule,
    SysDeptModule,
    SysLogModule,
    SysFeatureFlagModule,
  ],
})
export class SystemModule {}
