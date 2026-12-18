/**
 * @file 指标模块
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { MetricsService } from "./metrics.service";
import { MetricsMiddleware } from "./metrics.middleware";
import { MetricsController } from "./metrics.controller";

@Module({
  // MetricsService 需要读取 Prisma 连接池指标
  imports: [ServerCoreModule],
  controllers: [MetricsController],
  providers: [MetricsService, MetricsMiddleware],
  exports: [MetricsService, MetricsMiddleware],
})
export class MetricsModule {}
