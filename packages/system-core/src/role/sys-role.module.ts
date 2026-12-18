/**
 * @file 角色管理模块
 *
 * 注册角色域服务。PrismaService / RedisService / CacheHelper
 * 由显式导入的 ServerCoreModule 提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { RbacModule } from "../rbac/rbac.module";
import { RoleAuthzService } from "./role-authz.service";
import { RoleGrantService } from "./role-grant.service";
import { SysRoleService } from "./sys-role.service";

@Module({
  imports: [ServerCoreModule, RbacModule],
  providers: [SysRoleService, RoleAuthzService, RoleGrantService],
  exports: [SysRoleService],
})
export class SysRoleModule {}
