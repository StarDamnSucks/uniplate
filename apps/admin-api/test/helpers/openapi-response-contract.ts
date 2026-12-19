/**
 * @file 运行时 OpenAPI 响应契约校验
 *
 * 集成测试通过 createIntegrationApp() 挂载本中间件：每个 HTTP 响应写出前，
 * 按 api-swagger.json 校验状态码与响应体 schema（统一包装 + 错误响应）。
 * 校验结果先记入待断言列表，由集成测试的 afterEach 钩子统一断言，避免在
 * 响应写出路径抛错掩盖业务断言。
 *
 * 路径解析顺序：先精确匹配 OpenAPI 路径，再匹配带 {param} 的模板路径
 * （静态段越多越优先，如 /sys-logs/operations/batch 优先于 .../{id}）。
 */

import type { NextFunction, Request, Response } from "express";
import {
  OPENAPI_RESPONSE_CONTRACT_ALLOWLIST,
  type OpenApiResponseContractAllowlistEntry,
} from "./openapi-response-contract.allowlist";
import {
  collectSwaggerSchemaViolations,
  loadSwaggerDocument,
  type SwaggerDocument,
  type SwaggerOperation,
} from "./swagger-contract";

/** 违规类别：路径未声明 / 方法未声明 / 状态码未声明 / 响应体不符合 schema */
export type OpenApiResponseViolationKind =
  | "path"
  | "method"
  | "status"
  | "schema";

/** 一条运行时响应契约违规 */
export interface OpenApiResponseViolation {
  kind: OpenApiResponseViolationKind;
  /** 大写 HTTP 方法 */
  method: string;
  /** 实际请求路径（不含查询串） */
  actualPath: string;
  /** 匹配到的 OpenAPI 路径模板；路径未声明时为 null */
  openApiPath: string | null;
  status: number;
  /** 错误关键字；非 schema 违规对应 kind 或 path/method/status */
  keyword: string;
  /** JSON Pointer，如 /data/rows/0/deptId；根为 "" */
  instancePath: string;
  /** 相关字段名（缺失字段、多余字段等） */
  param?: string;
  message: string;
  /** 白名单匹配用的精确签名 */
  signature: string;
}

/** 去掉查询串、统一前导/尾部斜杠后的请求路径 */
export function normalizeActualPath(rawPath: string): string {
  const withoutQuery = rawPath.split("?")[0] ?? "/";
  const withLeadingSlash = withoutQuery.startsWith("/")
    ? withoutQuery
    : `/${withoutQuery}`;
  return withLeadingSlash.length > 1
    ? withLeadingSlash.replace(/\/+$/, "")
    : withLeadingSlash;
}

/** 把 OpenAPI 路径模板（如 /sys-users/{id}）编译为正则 */
function compilePathTemplate(template: string): RegExp {
  const source = template
    .split("/")
    .map((segment) => {
      if (segment.startsWith("{") && segment.endsWith("}")) return "[^/]+";
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^${source}$`);
}

/** 匹配到的 OpenAPI 路径项 */
export interface OpenApiPathMatch {
  /** OpenAPI 路径模板 */
  template: string;
  /** 该路径下的全部 method 定义（可能包含 parameters 等非 method 键） */
  pathItem: Record<string, SwaggerOperation>;
}

/**
 * 按实际请求路径查找 OpenAPI 路径模板
 *
 * 精确路径优先；模板路径按静态段数量降序，保证 batch/options 等静态段
 * 不会被 {id} 模板抢先匹配。
 */
export function matchOpenApiPath(
  document: SwaggerDocument,
  actualPath: string,
): OpenApiPathMatch | null {
  const normalized = normalizeActualPath(actualPath);
  const exact = document.paths[normalized];
  if (exact) return { template: normalized, pathItem: exact };

  let best: (OpenApiPathMatch & { staticSegments: number }) | null = null;
  for (const [template, pathItem] of Object.entries(document.paths)) {
    if (!compilePathTemplate(template).test(normalized)) continue;
    const staticSegments = template
      .split("/")
      .filter((segment) => segment.length > 0 && !segment.startsWith("{"))
      .length;
    if (
      !best ||
      staticSegments > best.staticSegments ||
      (staticSegments === best.staticSegments &&
        template.length > best.template.length)
    ) {
      best = { template, pathItem, staticSegments };
    }
  }
  if (!best) return null;
  return { template: best.template, pathItem: best.pathItem };
}

/** schema 违规签名：keyword:instancePath[:param] */
function createSchemaSignature(
  keyword: string,
  instancePath: string,
  param?: string,
): string {
  return `${keyword}:${instancePath}${param === undefined ? "" : `:${param}`}`;
}

/**
 * 生成一次 HTTP 响应的全部契约违规（不应用白名单）
 *
 * @param method - HTTP 方法（大小写均可）
 * @param rawPath - 请求路径或含查询串的 originalUrl
 * @param status - 实际 HTTP 状态码
 * @param body - 实际写出的 JSON 响应体（JSON 序列化后的形态）
 */
export function createOpenApiResponseViolations(
  method: string,
  rawPath: string,
  status: number,
  body: unknown,
): OpenApiResponseViolation[] {
  const document = loadSwaggerDocument();
  const normalizedMethod = method.toUpperCase();
  const actualPath = normalizeActualPath(rawPath);
  const matched = matchOpenApiPath(document, actualPath);

  if (!matched) {
    return [
      {
        kind: "path",
        method: normalizedMethod,
        actualPath,
        openApiPath: null,
        status,
        keyword: "path",
        instancePath: "",
        message: `OpenAPI 未声明路径 ${normalizedMethod} ${actualPath}（状态 ${status}）`,
        signature: "path",
      },
    ];
  }

  const operation = matched.pathItem[normalizedMethod.toLowerCase()];
  if (!operation) {
    return [
      {
        kind: "method",
        method: normalizedMethod,
        actualPath,
        openApiPath: matched.template,
        status,
        keyword: "method",
        instancePath: "",
        message: `OpenAPI 未声明 ${matched.template} 的 ${normalizedMethod} 方法响应（状态 ${status}）`,
        signature: `method:${normalizedMethod}`,
      },
    ];
  }

  const response = operation.responses?.[String(status)];
  if (!response) {
    return [
      {
        kind: "status",
        method: normalizedMethod,
        actualPath,
        openApiPath: matched.template,
        status,
        keyword: "status",
        instancePath: "",
        message: `OpenAPI 未声明 ${normalizedMethod} ${matched.template} 的状态码 ${status}`,
        signature: `status:${status}`,
      },
    ];
  }

  const schema = response.content?.["application/json"]?.schema;
  if (!schema) {
    return [
      {
        kind: "schema",
        method: normalizedMethod,
        actualPath,
        openApiPath: matched.template,
        status,
        keyword: "response",
        instancePath: "",
        message: `OpenAPI 未声明 ${normalizedMethod} ${matched.template} 状态 ${status} 的 application/json 响应 schema`,
        signature: "schema:missing",
      },
    ];
  }

  const schemaViolations = collectSwaggerSchemaViolations(
    schema,
    body,
    "",
    document.components?.schemas ?? {},
  );
  return schemaViolations.map((item): OpenApiResponseViolation => {
    const violation: OpenApiResponseViolation = {
      kind: "schema",
      method: normalizedMethod,
      actualPath,
      openApiPath: matched.template,
      status,
      keyword: item.keyword,
      instancePath: item.instancePath,
      message: `${normalizedMethod} ${matched.template} ${status} ${item.message}`,
      signature: createSchemaSignature(
        item.keyword,
        item.instancePath,
        item.param,
      ),
    };
    if (item.param !== undefined) violation.param = item.param;
    return violation;
  });
}

/** 判断一条违规是否命中白名单（method + path + status + signature 全等） */
export function isOpenApiViolationAllowlisted(
  violation: OpenApiResponseViolation,
  allowlist: readonly OpenApiResponseContractAllowlistEntry[] = OPENAPI_RESPONSE_CONTRACT_ALLOWLIST,
): boolean {
  const targetPath = violation.openApiPath ?? violation.actualPath;
  return allowlist.some(
    (entry) =>
      entry.method.toUpperCase() === violation.method &&
      entry.path === targetPath &&
      entry.status === violation.status &&
      entry.signature === violation.signature,
  );
}

const pendingViolations: OpenApiResponseViolation[] = [];
const runtimeStats = { responses: 0, allowlisted: 0 };

/**
 * 记录一次响应并暂存未命中白名单的违规
 *
 * 由中间件调用；单元测试也可直接调用后 drain 断言。
 */
export function recordOpenApiResponse(
  method: string,
  rawPath: string,
  status: number,
  body: unknown,
): void {
  runtimeStats.responses += 1;
  const violations = createOpenApiResponseViolations(
    method,
    rawPath,
    status,
    body,
  );
  for (const violation of violations) {
    if (isOpenApiViolationAllowlisted(violation)) {
      runtimeStats.allowlisted += 1;
      continue;
    }
    pendingViolations.push(violation);
  }
}

/** 取出并清空当前暂存的违规 */
export function drainOpenApiResponseViolations(): OpenApiResponseViolation[] {
  return pendingViolations.splice(0, pendingViolations.length);
}

/** 重置运行时契约校验状态（测试隔离用） */
export function resetOpenApiResponseContractState(): void {
  pendingViolations.length = 0;
  runtimeStats.responses = 0;
  runtimeStats.allowlisted = 0;
}

/** 当前累计统计：校验过的响应数、白名单命中数、待断言违规数 */
export function getOpenApiResponseContractStats(): {
  responses: number;
  allowlisted: number;
  pending: number;
} {
  return {
    responses: runtimeStats.responses,
    allowlisted: runtimeStats.allowlisted,
    pending: pendingViolations.length,
  };
}

/** 把违规列表格式化为易读的测试失败信息 */
export function formatOpenApiResponseViolations(
  violations: readonly OpenApiResponseViolation[],
): string {
  const lines = violations.map((violation, index) => {
    const path = violation.openApiPath ?? violation.actualPath;
    return `${index + 1}. [${violation.method} ${violation.status}] ${path} (${violation.signature}) - ${violation.message}`;
  });
  return [
    `OpenAPI 运行时响应契约未通过，共 ${violations.length} 条：`,
    ...lines,
    "修复响应或 OpenAPI 文档；确属已知不一致时在 test/helpers/openapi-response-contract.allowlist.ts 中按精确签名登记原因。",
  ].join("\n");
}

/**
 * 断言当前没有待处理的响应契约违规（afterEach/afterAll 钩子调用）
 *
 * @throws 存在违规或校验器自身异常时抛出，附完整违规列表
 */
export function assertNoPendingOpenApiResponseViolations(): void {
  const violations = drainOpenApiResponseViolations();
  if (violations.length > 0) {
    throw new Error(formatOpenApiResponseViolations(violations));
  }
}

/** Express 中间件：包裹 res.json/res.send，在真实响应写出前记录并校验响应体 */
export function openApiResponseContractMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const method = req.method;
  const rawPath = req.originalUrl || req.url || "/";
  let captured = false;
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);

  /** 记录一次响应：JSON 形态按客户端实际收到的 JSON 解析后校验 */
  const capture = (body: unknown): void => {
    if (captured) return;
    captured = true;
    let jsonBody: unknown = body;
    if (typeof body === "string") {
      try {
        jsonBody = JSON.parse(body) as unknown;
      } catch {
        // 非 JSON 文本保持原样，交给校验器报类型错误
      }
    } else {
      try {
        // 校验客户端实际收到的 JSON 形态（去掉 undefined 字段等）
        jsonBody = JSON.parse(JSON.stringify(body)) as unknown;
      } catch {
        // 无法序列化的值保持原样，交给校验器报类型错误
      }
    }
    try {
      recordOpenApiResponse(method, rawPath, res.statusCode, jsonBody);
    } catch (error) {
      // 校验器自身异常不能变成接口 500，记入待断言列表由 afterEach 报错
      pendingViolations.push({
        kind: "schema",
        method: method.toUpperCase(),
        actualPath: normalizeActualPath(rawPath),
        openApiPath: null,
        status: res.statusCode,
        keyword: "validator",
        instancePath: "",
        message: `OpenAPI 响应契约校验器异常：${error instanceof Error ? error.message : String(error)}`,
        signature: "validator:error",
      });
    }
  };

  res.json = ((body?: unknown) => {
    capture(body);
    return originalJson(body);
  }) as Response["json"];

  res.send = ((body?: unknown) => {
    capture(body);
    return originalSend(body);
  }) as Response["send"];

  next();
}
