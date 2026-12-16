/**
 * @file 用户管理模块
 *
 * 注册用户域服务。PrismaService / RedisService / CacheHelper
 * 由 server-core 的全局基础设施模块提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { RbacModule } from "../rbac/rbac.module";
import { SysUserService } from "./sys-user.service";
import { UserRoleService } from "./user-role.service";
import { UserAuthzService } from "./user-authz.service";
import { UserQueryService } from "./user-query.service";
import { UserWriteService } from "./user-write.service";

@Module({
  imports: [RbacModule],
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
