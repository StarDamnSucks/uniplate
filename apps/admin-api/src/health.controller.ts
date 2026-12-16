/**
 * @file 健康检查控制器
 *
 * 提供应用健康检查端点，用于负载均衡器、容器编排等场景检测服务可用性。
 * 数据库与 Redis 均为运行期关键依赖（Redis 承载限流与缓存），任一不可用
 * 都视为服务未就绪并返回 503。
 *
 * 失败响应只给通用文案：该端点匿名可访问，不应把内部组件与拓扑细节
 * 暴露给外部探测方；具体不可用的组件写入服务端日志。
 */

import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse } from "@nestjs/swagger";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { Public } from "@uniplate/system-core";
import { Throttle } from "@nestjs/throttler";
import { HealthResponseDto } from "@/dto/health-response.dto";

/**
 * 健康检查控制器
 *
 * 提供 GET /health 端点，返回服务运行状态（含数据库和 Redis 连通性）
 */
@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  /** 最近一次检查结果（1 秒内复用） */
  private lastCheck: { at: number; checks: Record<string, string> } | null =
    null;

  /** 上次记录失败日志的时间：故障期间避免每次探测都刷一条 */
  private lastFailureLogAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * 健康检查接口
   *
   * 检查数据库和 Redis 连通性，任一不可用时返回 503。
   * 只有全部依赖可用才返回 status=ok。
   *
   * @returns 包含各组件状态的响应对象
   * @throws ServiceUnavailableException 任一依赖不可用时抛出
   */
  @Get("health")
  @Public()
  // 健康检查也要限流：匿名客户端可无限速请求，每次打一次 DB + Redis。
  // 但探针（liveness/readiness/startup）叠加负载均衡检查可能超过 30/min，
  // 一旦被 429 会被编排器误判为不健康；1 秒结果缓存已把 DB 压力封顶在 ~60/min。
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
  async health() {
    // 1 秒成功结果缓存：容器/LB 高频探测时避免把 DB 连接池当成放大器。
    // 失败结果不缓存，保证依赖恢复后能立即反映。
    const now = Date.now();
    // 测试环境禁用缓存，避免同一实例跨用例串结果
    const cacheTtl = process.env.NODE_ENV === "test" ? 0 : 1000;
    if (cacheTtl > 0 && this.lastCheck && now - this.lastCheck.at < cacheTtl) {
      return { status: "ok", ...this.lastCheck.checks };
    }

    const checks: Record<string, string> = {};

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      checks.database = "connected";
    } catch {
      checks.database = "disconnected";
    }

    try {
      await this.redis.getClient().ping();
      checks.redis = "connected";
    } catch {
      checks.redis = "disconnected";
    }

    const failed = Object.entries(checks)
      .filter(([, status]) => status !== "connected")
      .map(([component]) => component);

    if (failed.length > 0) {
      this.lastCheck = null;
      const logNow = Date.now();
      if (logNow - this.lastFailureLogAt >= 60_000) {
        this.lastFailureLogAt = logNow;
        this.logger.warn(`健康检查失败: ${failed.join(", ")} 不可用`);
      }
      throw new ServiceUnavailableException("服务暂时不可用，请稍后重试");
    }

    this.lastCheck = { at: now, checks };
    return { status: "ok", ...checks };
  }
}
