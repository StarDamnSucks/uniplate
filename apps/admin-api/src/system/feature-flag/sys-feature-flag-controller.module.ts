/**
 * @file 功能开关控制器模块
 *
 * 只导入功能开关领域模块 SysFeatureFlagModule；聚合入口见 `controllers.module.ts`。
 */

import { Module } from "@nestjs/common";
import { SysFeatureFlagModule } from "@uniplate/system-core";
import { SysFeatureFlagController } from "./sys-feature-flag.controller";

@Module({
  imports: [SysFeatureFlagModule],
  controllers: [SysFeatureFlagController],
})
export class SysFeatureFlagControllerModule {}
