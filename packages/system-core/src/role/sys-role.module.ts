/**
 * @file 角色管理模块
 *
 * 注册角色域服务。PrismaService / RedisService / CacheHelper
 * 由 @Global 模块提供，无需在此重复导入。
 */

import { Module } from "@nestjs/common";
import { SysRoleService } from "./sys-role.service";

@Module({
  providers: [SysRoleService],
  exports: [SysRoleService],
})
export class SysRoleModule {}
