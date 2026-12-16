/**
 * @file Prometheus 指标端点
 *
 * GET /metrics，默认关闭；设置 METRICS_ENABLED=true 后启用。
 * 启用时必须配置 METRICS_TOKEN（Bearer）保护；缺少 Token 时拒绝访问，
 * 不会退化为匿名可读。
 */

import {
  Controller,
  Get,
  Headers,
  NotFoundException,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import { Public } from "@uniplate/system-core";
import { getEnv } from "@/config/env";
import { MetricsService } from "./metrics.service";

/** 常量时间比较 Bearer Token，避免通过响应时间推测 Token */
function matchesBearer(authorization: string | undefined, token: string) {
  const prefix = "Bearer ";
  if (!authorization?.startsWith(prefix)) return false;
  const actual = Buffer.from(authorization.slice(prefix.length));
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * 是否允许访问指标端点
 *
 * 未配置 Token 时一律拒绝（fail-closed）：不能因为缺配置就退化成
 * 匿名可读。正常情况下 env 校验已保证启用指标时 Token 必填，
 * 这里兜住运行期被清空或校验被绕过的场景。
 */
export function isMetricsAuthorized(
  authorization: string | undefined,
  token: string | undefined,
): boolean {
  if (!token) return false;
  return matchesBearer(authorization, token);
}

@ApiExcludeController()
@Controller("metrics")
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  @Public()
  async getMetrics(
    @Headers("authorization") authorization: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const env = getEnv();
    if (env.METRICS_ENABLED !== "true") {
      throw new NotFoundException();
    }

    const token = env.METRICS_TOKEN;
    if (!isMetricsAuthorized(authorization, token)) {
      throw new UnauthorizedException("指标访问令牌无效");
    }

    res.setHeader("Content-Type", this.metrics.contentType);
    res.send(await this.metrics.metrics());
  }
}
