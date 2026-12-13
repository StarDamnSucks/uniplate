/**
 * @file 部门管理模块
 *
 * 注册部门域服务。PrismaService / RedisService / CacheHelper
 * 由 @Global 模块提供，无需在此重复导入。
 */

import { Module } from "@nestjs/common";
import { SysRoleModule } from "../role/sys-role.module";
import { SysDeptService } from "./sys-dept.service";

@Module({
  imports: [SysRoleModule],
  providers: [SysDeptService],
  exports: [SysDeptService],
})
export class SysDeptModule {}
