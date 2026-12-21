/**
 * @file 运行时 OpenAPI 响应契约校验器单测
 *
 * 不依赖数据库/Redis：直接对 api-swagger.json 构造响应体，验证
 * - 成功包装与错误包装可通过；
 * - 多字段、缺字段、类型错误、未声明状态码/方法/路径都会变红；
 * - 白名单必须精确匹配 method + path + status + signature；
 * - 记录/排空钩子行为正确。
 */
import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { OPENAPI_RESPONSE_CONTRACT_ALLOWLIST } from "./helpers/openapi-response-contract.allowlist";
import {
  assertNoPendingOpenApiResponseViolations,
  createOpenApiResponseViolations,
  getOpenApiResponseContractStats,
  isOpenApiViolationAllowlisted,
  matchOpenApiPath,
  openApiResponseContractMiddleware,
  recordOpenApiResponse,
  resetOpenApiResponseContractState,
} from "./helpers/openapi-response-contract";
import { loadSwaggerDocument } from "./helpers/swagger-contract";

/** 通过 GET /health 200 的最小合法响应体 */
function healthBody(data: Record<string, unknown> = {}) {
  return {
    code: 0,
    message: "ok",
    data: {
      status: "ok",
      database: "connected",
      redis: "connected",
      ...data,
    },
  };
}

/** 提取违规签名列表 */
function signatures(values: ReturnType<typeof createOpenApiResponseViolations>) {
  return values.map((item) => item.signature);
}

describe("OpenAPI 运行时响应契约", () => {
  it("合法成功包装与合法错误包装均通过", () => {
    expect(
      createOpenApiResponseViolations("GET", "/health", 200, healthBody()),
    ).toEqual([]);
    expect(
      createOpenApiResponseViolations("GET", "/sys-users", 401, {
        code: 10002,
        message: "未认证",
        data: null,
      }),
    ).toEqual([]);
  });

  it("多返回一个文档未声明的字段会失败", () => {
    const violations = createOpenApiResponseViolations(
      "GET",
      "/health",
      200,
      healthBody({ buildVersion: "1.0.0" }),
    );
    expect(signatures(violations)).toContain(
      "additionalProperties:/data/buildVersion:buildVersion",
    );
  });

  it("少返回一个必填字段会失败", () => {
    const body = healthBody();
    delete (body.data as Record<string, unknown>)["redis"];
    const violations = createOpenApiResponseViolations(
      "GET",
      "/health",
      200,
      body,
    );
    expect(signatures(violations)).toContain("required:/data:redis");
  });

  it("字段类型不符会失败", () => {
    const violations = createOpenApiResponseViolations(
      "GET",
      "/health",
      200,
      healthBody({ database: 1 }),
    );
    expect(signatures(violations)).toContain("type:/data/database");
  });

  it("错误响应缺少统一包装字段会失败", () => {
    const violations = createOpenApiResponseViolations(
      "GET",
      "/sys-users",
      401,
      { code: 10002, message: "未认证" },
    );
    expect(signatures(violations)).toContain("required::data");
  });

  it("allOf 合并后的列表响应包装可通过", () => {
    expect(
      createOpenApiResponseViolations("GET", "/sys-users", 200, {
        code: 0,
        message: "ok",
        data: { rows: [], total: 0, pageNum: 1, pageSize: 10 },
      }),
    ).toEqual([]);
  });

  it("未声明的状态码、方法、路径会分别失败", () => {
    const statusViolation = createOpenApiResponseViolations(
      "POST",
      "/auth/login",
      201,
      { code: 0, message: "ok", data: {} },
    );
    expect(statusViolation).toHaveLength(1);
    expect(statusViolation[0]).toMatchObject({
      kind: "status",
      signature: "status:201",
      openApiPath: "/auth/login",
    });

    const methodViolation = createOpenApiResponseViolations(
      "PUT",
      "/health",
      200,
      {},
    );
    expect(methodViolation).toHaveLength(1);
    expect(methodViolation[0]).toMatchObject({
      kind: "method",
      signature: "method:PUT",
      openApiPath: "/health",
    });

    const pathViolation = createOpenApiResponseViolations(
      "GET",
      "/not-in-openapi",
      404,
      {},
    );
    expect(pathViolation).toHaveLength(1);
    expect(pathViolation[0]).toMatchObject({
      kind: "path",
      signature: "path",
      openApiPath: null,
    });
  });

  it("模板路径、查询串与静态段优先级匹配正确", () => {
    const document = loadSwaggerDocument();
    expect(matchOpenApiPath(document, "/sys-depts/12/sensitive")?.template).toBe(
      "/sys-depts/{id}/sensitive",
    );
    expect(
      matchOpenApiPath(document, "/sys-logs/operations/batch")?.template,
    ).toBe("/sys-logs/operations/batch");
    expect(
      matchOpenApiPath(document, "/sys-logs/operations/12")?.template,
    ).toBe("/sys-logs/operations/{id}");

    expect(
      createOpenApiResponseViolations(
        "GET",
        "/sys-depts/12/sensitive?trace=1",
        200,
        { code: 0, message: "ok", data: { fields: { email: null } } },
      ),
    ).toEqual([]);
  });

  it("白名单必须精确匹配 method/path/status/signature", () => {
    const violations = createOpenApiResponseViolations(
      "GET",
      "/health",
      200,
      healthBody({ buildVersion: "1.0.0" }),
    );
    const violation = violations[0];
    expect(violation).toBeDefined();
    if (!violation) return;

    const entry = {
      method: "GET",
      path: "/health",
      status: 200,
      signature: violation.signature,
      reason: "单测示例",
    };
    expect(isOpenApiViolationAllowlisted(violation, [entry])).toBe(true);
    expect(
      isOpenApiViolationAllowlisted(violation, [
        { ...entry, signature: "type:/data/buildVersion" },
      ]),
    ).toBe(false);
    expect(
      isOpenApiViolationAllowlisted(violation, [
        { ...entry, path: "/health/ready" },
      ]),
    ).toBe(false);
    expect(
      isOpenApiViolationAllowlisted(violation, [{ ...entry, status: 422 }]),
    ).toBe(false);
  });

  it("记录违规后可由钩子排空并断言", () => {
    resetOpenApiResponseContractState();
    recordOpenApiResponse("GET", "/health", 200, healthBody());
    expect(getOpenApiResponseContractStats()).toMatchObject({
      responses: 1,
      pending: 0,
    });
    expect(() => assertNoPendingOpenApiResponseViolations()).not.toThrow();

    recordOpenApiResponse(
      "GET",
      "/health",
      200,
      healthBody({ buildVersion: "1.0.0" }),
    );
    expect(getOpenApiResponseContractStats()).toMatchObject({
      responses: 2,
      pending: 1,
    });
    expect(() => assertNoPendingOpenApiResponseViolations()).toThrow(
      /OpenAPI 运行时响应契约未通过/,
    );
    expect(getOpenApiResponseContractStats().pending).toBe(0);
    expect(() => assertNoPendingOpenApiResponseViolations()).not.toThrow();
    resetOpenApiResponseContractState();
  });

  it("中间件同时捕获 res.json 与直接 res.send 的响应", async () => {
    resetOpenApiResponseContractState();
    const app = express();
    app.use(openApiResponseContractMiddleware);
    app.get("/health", (_req, res) => {
      res.json(healthBody({ buildVersion: "1.0.0" }));
    });
    app.get("/plain-text", (_req, res) => {
      res.send("not-json");
    });
    try {
      await request(app).get("/health").expect(200);
      expect(getOpenApiResponseContractStats()).toMatchObject({
        responses: 1,
        pending: 1,
      });

      await request(app).get("/plain-text").expect(200);
      const stats = getOpenApiResponseContractStats();
      expect(stats.responses).toBe(2);
      expect(stats.pending).toBe(2);
      expect(() => assertNoPendingOpenApiResponseViolations()).toThrow(
        /additionalProperties:\/data\/buildVersion/,
      );
    } finally {
      resetOpenApiResponseContractState();
    }
  });

  it("白名单条目可数、无重复且每条都有原因", () => {
    const keys = OPENAPI_RESPONSE_CONTRACT_ALLOWLIST.map(
      (entry) =>
        `${entry.method} ${entry.path} ${entry.status} ${entry.signature}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    for (const [index, entry] of OPENAPI_RESPONSE_CONTRACT_ALLOWLIST.entries()) {
      expect(entry.reason.trim().length, keys[index] ?? "").toBeGreaterThan(0);
      expect(entry.method).toBe(entry.method.toUpperCase());
      expect(entry.signature.length).toBeGreaterThan(0);
      expect(entry.signature).not.toContain("*");
    }
  });
});
