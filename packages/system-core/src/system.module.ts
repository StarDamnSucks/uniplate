/**
 * @file 系统管理聚合模块
 *
 * 按领域拆分为独立模块后在此聚合，对外仍以 SystemModule 作为统一入口。
 * 每个领域模块只导出自己域内的 Service，便于按需导入与独立测试。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { AuthModule } from "./auth/auth.module";
import { RbacModule } from "./rbac/rbac.module";
import { SysUserModule } from "./user/sys-user.module";
import { SysRoleModule } from "./role/sys-role.module";
import { SysMenuModule } from "./menu/sys-menu.module";
import { SysDeptModule } from "./dept/sys-dept.module";
import { SysLogModule } from "./log/sys-log.module";

@Module({
  imports: [
    ServerCoreModule,
    RbacModule,
    AuthModule,
    SysUserModule,
    SysRoleModule,
    SysMenuModule,
    SysDeptModule,
    SysLogModule,
  ],
  exports: [
    RbacModule,
    AuthModule,
    SysUserModule,
    SysRoleModule,
    SysMenuModule,
    SysDeptModule,
    SysLogModule,
  ],
})
export class SystemModule {}
