/**
 * @file 用户管理模块
 *
 * 注册用户域服务。PrismaService / RedisService / CacheHelper
 * 由 @Global 模块提供，无需在此重复导入。
 */

import { Module } from "@nestjs/common";
import { SysUserService } from "./sys-user.service";
import { UserRoleService } from "./user-role.service";
import { UserAuthzService } from "./user-authz.service";
import { UserQueryService } from "./user-query.service";
import { UserWriteService } from "./user-write.service";

@Module({
  providers: [
    SysUserService,
    UserRoleService,
    UserAuthzService,
    UserQueryService,
    UserWriteService,
  ],
  exports: [
    SysUserService,
    UserRoleService,
    UserAuthzService,
  ],
})
export class SysUserModule {}
