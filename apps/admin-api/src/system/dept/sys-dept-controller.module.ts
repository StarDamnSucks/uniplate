/**
 * @file 部门管理控制器模块
 *
 * 只导入部门领域模块 SysDeptModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysDeptModule } from "@uniplate/system-core";
import { SysDeptController } from "./sys-dept.controller";

@Module({
  imports: [SysDeptModule],
  controllers: [SysDeptController],
})
export class SysDeptControllerModule {}
