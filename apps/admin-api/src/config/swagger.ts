/**
 * @file OpenAPI 文档构建
 *
 * 运行时 `/swagger` 与 `scripts/generate-swagger.ts` 共用同一份构建逻辑，
 * 保证导出的 `api-swagger.json` 与开发者看到的 UI 一致。
 *
 * 接口实际返回统一包装 `{ code, message, data }`，因此这里在 Nest 生成的
 * 原始文档之上做一次后处理：包装 2xx 响应、补充通用错误响应，并保留原业务
 * DTO 作为独立 component（前端仍可从生成类型中直接取 data 的类型）。
 */

import type { INestApplication } from "@nestjs/common";
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
  type OperationObject,
  type ReferenceObject,
  type ResponseObject,
  type SchemaObject,
} from "@nestjs/swagger";

/** 统一成功响应包装的组件名 */
const API_RESPONSE_SCHEMA = "ApiResponse";

/** 统一错误响应包装的组件名 */
const API_ERROR_RESPONSE_SCHEMA = "ApiErrorResponse";

/** OpenAPI PathItem 上可执行的 HTTP 方法 */
const HTTP_METHODS = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "trace",
] as const;

/** 通用错误响应描述 */
const ERROR_RESPONSES: Record<string, string> = {
  "400": "请求参数错误",
  "401": "未认证或凭证已失效",
  "403": "无权限访问",
  "404": "资源不存在",
  "409": "资源冲突",
  "429": "请求过于频繁",
  "500": "服务器内部错误",
};

/**
 * 不做业务包装与错误响应建模的路径。
 *
 * /health 会被全局 ResponseTransformInterceptor 包装（健康检查测试据此断言），
 * 因此必须按普通业务接口建模；/metrics 由 @Res() 直接写出 Prometheus 文本，
 * 不经过拦截器，且控制器已用 @ApiExcludeController 从文档中排除。
 */
const NON_BUSINESS_PATHS = new Set(["/metrics"]);

/** 构建基础文档配置（标题、版本、Bearer 鉴权） */
export function buildSwaggerConfig() {
  return new DocumentBuilder()
    .setTitle("Admin API")
    .setVersion("1.0")
    // 不传 name 时 scheme 名为 bearer，与控制器上的无参 @ApiBearerAuth() 一致；
    // 传自定义名会让 operation 引用未声明的 scheme，Authorize 按钮失效。
    .addBearerAuth({ type: "http", scheme: "bearer", bearerFormat: "JWT" })
    .build();
}

/** 生成带统一响应包装与通用错误响应的 OpenAPI 文档 */
export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
  addSharedSchemas(document);

  for (const [path, pathItem] of Object.entries(document.paths ?? {})) {
    if (!pathItem || NON_BUSINESS_PATHS.has(path)) continue;
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!operation) continue;
      wrapSuccessResponses(operation);
      addErrorResponses(operation, method);
    }
  }

  return document;
}

/** 注册统一响应组件 */
function addSharedSchemas(document: OpenAPIObject): void {
  const components = (document.components ??= {});
  const schemas = (components.schemas ??= {});

  schemas[API_RESPONSE_SCHEMA] = {
    type: "object",
    required: ["code", "message", "data"],
    properties: {
      code: {
        type: "integer",
        description: "业务码，0 表示成功",
        example: 0,
      },
      message: { type: "string", description: "提示信息", example: "ok" },
      data: { description: "业务数据；失败时为 null" },
    },
  };

  schemas[API_ERROR_RESPONSE_SCHEMA] = {
    type: "object",
    required: ["code", "message", "data"],
    properties: {
      code: {
        type: "integer",
        description: "业务错误码（见 @uniplate/contracts 的 ERROR_CODES）",
        example: 10001,
      },
      message: {
        type: "string",
        description: "错误提示",
        example: "请求参数错误",
      },
      data: { description: "固定为 null" },
      requestId: {
        type: "string",
        description: "本次请求的排障 ID（同时出现在 X-Request-Id 响应头）",
      },
    },
  };
}

/** 把 2xx JSON 响应包装成 `{ code, message, data }` */
function wrapSuccessResponses(operation: OperationObject): void {
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    if (!/^2\d\d$/.test(status)) continue;
    const json = getJsonContent(response);
    if (!json) continue;
    const dataSchema: SchemaObject | ReferenceObject = json.schema ?? {};
    json.schema = {
      allOf: [
        { $ref: `#/components/schemas/${API_RESPONSE_SCHEMA}` },
        { type: "object", properties: { data: dataSchema } },
      ],
    };
  }
}

/** 取响应的 application/json 内容；非 JSON 响应返回 undefined */
function getJsonContent(response: ReferenceObject | ResponseObject | undefined) {
  // 响应也可能是 $ref 引用，此时没有 content，保持原样
  if (!response || !("content" in response)) return undefined;
  return response.content?.["application/json"];
}

/** 追加通用错误响应（不覆盖控制器已声明的状态码） */
function addErrorResponses(
  operation: OperationObject,
  method: (typeof HTTP_METHODS)[number],
): void {
  const responses = (operation.responses ??= {});
  const secured =
    Array.isArray(operation.security) && operation.security.length > 0;

  const statuses = new Set(["400", "401", "429", "500"]);
  if (secured) statuses.add("403");
  if (hasPathParameters(operation)) statuses.add("404");
  if (["post", "put", "patch", "delete"].includes(method)) statuses.add("409");

  for (const status of statuses) {
    if (responses[status]) continue;
    const description = ERROR_RESPONSES[status];
    if (description === undefined) continue;
    responses[status] = {
      description,
      content: {
        "application/json": {
          schema: {
            $ref: `#/components/schemas/${API_ERROR_RESPONSE_SCHEMA}`,
          },
        },
      },
    };
  }
}

/** 是否声明了路径参数（用于决定是否声明 404） */
function hasPathParameters(operation: OperationObject): boolean {
  return (operation.parameters ?? []).some(
    (parameter) =>
      "in" in parameter &&
      parameter.in === "path",
  );
}
