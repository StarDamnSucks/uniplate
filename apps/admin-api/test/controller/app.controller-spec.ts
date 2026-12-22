/**
 * @file 应用控制器契约测试
 *
 * 测试应用的基本 HTTP 接口和全局行为：
 * - 健康检查端点
 * - 统一响应格式（ResponseTransformInterceptor）
 * - 全局异常处理（AllExceptionsFilter）
 * - 不存在的路由处理
 */

import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication, Controller, Get } from "@nestjs/common";
import request from "supertest";
import { CORE_GLOBAL_PROVIDERS } from "@uniplate/server-core";

/** 测试用控制器，模拟业务接口 */
@Controller("test")
class TestController {
  @Get("ok")
  ok() {
    return { foo: "bar" };
  }

  @Get("bigint")
  bigint() {
    return {
      id: BigInt("9007199254740993"),
      createdAt: new Date("2026-07-05T00:00:00.000Z"),
    };
  }

  @Get("error")
  error() {
    throw new Error("something went wrong");
  }
}

describe("应用全局行为 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [TestController],
      // 复用 CORE_GLOBAL_PROVIDERS，不代表完整 AppModule 装配
      providers: [...CORE_GLOBAL_PROVIDERS],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe("统一响应格式", () => {
    it("成功响应应包含 code=0、message 和 data 字段", () => {
      return request(app.getHttpServer())
        .get("/test/ok")
        .expect(200)
        .expect((res) => {
          expect(res.body).toHaveProperty("code", 0);
          expect(res.body).toHaveProperty("message", "ok");
          expect(res.body).toHaveProperty("data");
          expect(res.body.data).toEqual({ foo: "bar" });
        });
    });

    it("BigInt 响应应为 JSON 字符串并保持 application/json", () => {
      return request(app.getHttpServer())
        .get("/test/bigint")
        .expect(200)
        .expect("Content-Type", /^application\/json/)
        .expect((res) => {
          expect(res.body).toEqual({
            code: 0,
            message: "ok",
            data: {
              id: "9007199254740993",
              createdAt: "2026-07-05T00:00:00.000Z",
            },
          });
        });
    });

    it("异常响应应包含 code、message 和 data=null", () => {
      return request(app.getHttpServer())
        .get("/test/error")
        .expect(500)
        .expect((res) => {
          // 未迁移的异常按 HTTP 状态流入「通用」域，500 → ERROR_CODES.INTERNAL_ERROR
          expect(res.body).toHaveProperty("code", 10000);
          expect(res.body).toHaveProperty("message");
          expect(res.body.data).toBeNull();
        });
    });
  });

  describe("不存在的路由", () => {
    it("访问不存在的路由应返回 404", () => {
      return request(app.getHttpServer()).get("/nonexistent").expect(404);
    });
  });
});
