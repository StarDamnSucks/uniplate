/**
 * @file 功能开关模块
 *
 * 注册功能开关域服务；PrismaService / RedisService / CacheHelper
 * 由显式导入的 ServerCoreModule 提供。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { SysFeatureFlagService } from "./sys-feature-flag.service";

@Module({
  imports: [ServerCoreModule],
  providers: [SysFeatureFlagService],
  exports: [SysFeatureFlagService],
})
export class SysFeatureFlagModule {}
