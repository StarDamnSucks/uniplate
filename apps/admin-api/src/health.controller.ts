/**
 * @file 健康检查控制器
 *
 * 提供存活（liveness）与就绪（readiness）端点：
 * - GET /health/live：恒 200，只表示进程仍在运行，不访问外部依赖；
 * - GET /health/ready：检查数据库与 Redis，任一不可用返回 503；
 * - GET /health：ready 的向后兼容别名（既有探针与脚本仍指向它）。
 *
 * 失败响应只给通用文案：该端点匿名可访问，不应把内部组件与拓扑细节
 * 暴露给外部探测方；具体不可用的组件写入服务端日志。
 */

import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse } from "@nestjs/swagger";
import { Public } from "@uniplate/system-core";
import { Throttle } from "@nestjs/throttler";
import {
  HealthLiveResponseDto,
  HealthResponseDto,
} from "@/dto/health-response.dto";
import { HealthService } from "@/health.service";

/**
 * 健康检查控制器
 *
 * 控制器只做 HTTP 语义映射，依赖探测、缓存与日志节流在 HealthService。
 */
@Controller()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /**
   * 存活检查
   *
   * 只反映进程能否响应请求，不访问数据库/Redis：依赖抖动不应让编排器
   * 误判进程死亡并重启容器。
   */
  @Get("health/live")
  @Public()
  // 探针高频访问需要限流；120/min 与 1 秒结果缓存配合，避免 429 被误判为不健康
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOkResponse({ type: HealthLiveResponseDto })
  live() {
    return { status: "ok" };
  }

  /**
   * 就绪检查
   *
   * 检查数据库和 Redis 连通性，任一不可用或实例进入优雅关闭时返回 503。
   * /health 保持与 /health/ready 等价的旧行为，避免既有探针失效。
   */
  @Get(["health", "health/ready"])
  @Public()
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOkResponse({ type: HealthResponseDto })
  @ApiServiceUnavailableResponse({
    description: "数据库或 Redis 不可用",
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/ApiErrorResponse" },
      },
    },
  })
  async ready() {
    const result = await this.health.checkReadiness();
    if (!result.ready) {
      throw new ServiceUnavailableException("服务暂时不可用，请稍后重试");
    }
    return { status: "ok", ...result.checks };
  }
}
