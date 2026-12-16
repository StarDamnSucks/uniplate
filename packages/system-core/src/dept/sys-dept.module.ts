/**
 * @file 部门管理模块
 *
 * 注册部门域服务。PrismaService / RedisService / CacheHelper
 * 由 server-core 的全局基础设施模块提供；RbacModule 显式导入。
 */

import { Module } from "@nestjs/common";
import { RbacModule } from "../rbac/rbac.module";
import { SysRoleModule } from "../role/sys-role.module";
import { SysDeptService } from "./sys-dept.service";

@Module({
  imports: [RbacModule, SysRoleModule],
  providers: [SysDeptService],
  exports: [SysDeptService],
})
export class SysDeptModule {}
