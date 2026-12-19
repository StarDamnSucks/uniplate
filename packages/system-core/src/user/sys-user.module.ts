/**
 * @file 用户管理模块
 *
 * 注册用户域服务。PrismaService / RedisService / CacheHelper
 * 由显式导入的 ServerCoreModule 提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { RbacModule } from "../rbac/rbac.module";
import { SysLogModule } from "../log/sys-log.module";
import { SysUserService } from "./sys-user.service";
import { UserRoleService } from "./user-role.service";
import { UserAuthzService } from "./user-authz.service";
import { UserQueryService } from "./user-query.service";
import { UserWriteService } from "./user-write.service";

@Module({
  imports: [ServerCoreModule, RbacModule, SysLogModule],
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
