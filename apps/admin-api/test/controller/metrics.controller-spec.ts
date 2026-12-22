/**
 * @file Web Vitals 上报端点测试
 *
 * 覆盖匿名上报成功、DTO 白名单校验与指标服务调用参数。
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MetricsController } from "@/metrics/metrics.controller";
import { MetricsService } from "@/metrics/metrics.service";
import { createTestApp } from "./helpers/create-test-app";

describe("Web Vitals 上报 (controller)", () => {
  let app: INestApplication;
  const recordWebVital = vi.fn().mockReturnValue(true);

  beforeEach(async () => {
    recordWebVital.mockClear();
    app = await createTestApp({
      controllers: [MetricsController],
      providers: [
        { provide: MetricsService, useValue: { recordWebVital } },
      ],
    });
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it("匿名上报合法采样返回 202 并记录指标", async () => {
    await request(app.getHttpServer())
      .post("/metrics/web-vitals")
      .send({ metric: "lcp", value: 1234.5, route: "/dashboard/default" })
      .expect(202)
      .expect((res) => {
        expect(res.body).toEqual({ code: 0, message: "ok", data: null });
      });

    expect(recordWebVital).toHaveBeenCalledWith(
      "lcp",
      "/dashboard/default",
      1234.5,
    );
  });

  it.each([
    ["未知指标", { metric: "ttfb", value: 1, route: "/auth/login" }],
    ["未知路由", { metric: "lcp", value: 1, route: "/system/users/123" }],
    ["负数指标值", { metric: "inp", value: -1, route: "/auth/login" }],
    ["缺少字段", { metric: "cls", route: "/auth/login" }],
    ["多余字段", { metric: "cls", value: 0.1, route: "/auth/login", x: 1 }],
  ])("%s 应返回 400 且不记录", async (_label, payload) => {
    await request(app.getHttpServer())
      .post("/metrics/web-vitals")
      .send(payload)
      .expect(400);

    expect(recordWebVital).not.toHaveBeenCalled();
  });
});
