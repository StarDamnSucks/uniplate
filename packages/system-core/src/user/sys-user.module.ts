/**
 * @file 用户管理模块
 *
 * 注册用户域服务。PrismaService / RedisService / CacheHelper
 * 由 @Global 模块提供，无需在此重复导入。
 */

import { Module } from "@nestjs/common";
import { SysUserService } from "./sys-user.service";
import { UserRoleService } from "./user-role.service";

@Module({
  providers: [SysUserService, UserRoleService],
  exports: [SysUserService, UserRoleService],
})
export class SysUserModule {}
