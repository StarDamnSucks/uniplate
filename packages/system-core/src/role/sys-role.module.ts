/**
 * @file 角色管理模块
 *
 * 注册角色域服务。PrismaService / RedisService / CacheHelper
 * 由 server-core 的全局基础设施模块提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { RbacModule } from "../rbac/rbac.module";
import { SysRoleService } from "./sys-role.service";

@Module({
  imports: [RbacModule],
  providers: [SysRoleService],
  exports: [SysRoleService],
})
export class SysRoleModule {}
