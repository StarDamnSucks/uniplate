/**
 * @file 部门管理模块
 *
 * 注册部门域服务。PrismaService / RedisService / CacheHelper
 * 由显式导入的 ServerCoreModule 提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { RbacModule } from "../rbac/rbac.module";
import { SysRoleModule } from "../role/sys-role.module";
import { SysLogModule } from "../log/sys-log.module";
import { SysDeptService } from "./sys-dept.service";

@Module({
  imports: [ServerCoreModule, RbacModule, SysRoleModule, SysLogModule],
  providers: [SysDeptService],
  exports: [SysDeptService],
})
export class SysDeptModule {}
