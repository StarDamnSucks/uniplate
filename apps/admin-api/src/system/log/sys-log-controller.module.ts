/**
 * @file 日志管理控制器模块
 *
 * 只导入日志领域模块 SysLogModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysLogModule } from "@uniplate/system-core";
import { SysLogController } from "./sys-log.controller";

@Module({
  imports: [SysLogModule],
  controllers: [SysLogController],
})
export class SysLogControllerModule {}
