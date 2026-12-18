/**
 * @file 指标模块
 */

import { Module } from "@nestjs/common";
import { MetricsService } from "./metrics.service";
import { MetricsMiddleware } from "./metrics.middleware";
import { MetricsController } from "./metrics.controller";

@Module({
  controllers: [MetricsController],
  providers: [MetricsService, MetricsMiddleware],
  exports: [MetricsService, MetricsMiddleware],
})
export class MetricsModule {}
