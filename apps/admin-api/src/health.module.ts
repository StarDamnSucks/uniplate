/**
 * @file 健康检查模块
 *
 * 独立承载健康检查控制器与服务；基础设施从 ServerCoreModule 显式导入，
 * 与业务领域模块保持隔离。
 */

import { Module } from "@nestjs/common";
import { ServerCoreModule } from "@uniplate/server-core";
import { HealthController } from "./health.controller";
import { HealthService } from "./health.service";

@Module({
  imports: [ServerCoreModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
