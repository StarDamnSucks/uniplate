/**
 * @file 集成测试 OpenAPI 响应契约断言钩子
 *
 * 每个测试用例（以及每个测试文件）结束后统一断言：期间由中间件记录的
 * 未命中白名单的响应契约违规必须为空。违规信息包含方法、路径、状态码
 * 与精确签名，直接指出应修复响应还是 OpenAPI 文档。
 */
import { afterAll, afterEach } from "vitest";
import { assertNoPendingOpenApiResponseViolations } from "../../helpers/openapi-response-contract";

afterEach(() => {
  assertNoPendingOpenApiResponseViolations();
});

afterAll(() => {
  assertNoPendingOpenApiResponseViolations();
});
