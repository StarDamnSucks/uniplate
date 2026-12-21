import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** 已提交的 OpenAPI 文档 */
const document = JSON.parse(
  readFileSync(resolve(__dirname, "../../../api-swagger.json"), "utf8"),
) as {
  paths: Record<
    string,
    Record<
      string,
      {
        parameters?: Array<{
          name: string;
          in: string;
          required?: boolean;
          schema?: { type?: string; maxLength?: number };
        }>;
        responses?: Record<
          string,
          {
            content?: {
              "application/json"?: {
                schema?: JsonSchema;
              };
            };
          }
        >;
      }
    >
  >;
  components: { schemas: Record<string, unknown> };
};

/** OpenAPI schema 中本测试关心的字段 */
interface JsonSchema {
  $ref?: string;
  type?: string;
  items?: { $ref?: string; type?: string };
  allOf?: Array<{
    $ref?: string;
    type?: string;
    properties?: { data?: JsonSchema };
  }>;
}

/** 取统一响应包装 `{ code, message, data }` 中的 data schema */
function getDataSchema(
  path: string,
  method: string,
  status = "200",
): JsonSchema | undefined {
  const schema = document.paths[path]?.[method]?.responses?.[status]?.content?.[
    "application/json"
  ]?.schema;

  expect(schema, `${method.toUpperCase()} ${path} 缺少响应 schema`).toBeDefined();
  expect(schema?.allOf?.[0]?.$ref).toBe("#/components/schemas/ApiResponse");
  return schema?.allOf?.[1]?.properties?.data;
}

/** 断言路径响应引用指定 schema */
function expectResponseRef(
  path: string,
  method: string,
  schemaName: string,
  status = "200",
): void {
  const data = getDataSchema(path, method, status);
  expect(data?.$ref).toBe(`#/components/schemas/${schemaName}`);
  expect(document.components.schemas[schemaName]).toBeDefined();
}

/** 断言路径响应为指定 schema 数组 */
function expectArrayResponseRef(
  path: string,
  method: string,
  schemaName: string,
): void {
  const data = getDataSchema(path, method);
  expect(data?.type).toBe("array");
  expect(data?.items?.$ref).toBe(`#/components/schemas/${schemaName}`);
  expect(document.components.schemas[schemaName]).toBeDefined();
}

describe("OpenAPI 响应契约", () => {
  it("认证接口包含响应 schema", () => {
    expectResponseRef("/auth/login", "post", "LoginResponseDto", "200");
    expectResponseRef("/auth/me", "get", "CurrentUserResponseDto");
  });

  it("系统管理列表接口包含响应 schema", () => {
    expectResponseRef("/sys-users", "get", "UserListResponseDto");
    expectResponseRef("/sys-roles", "get", "RoleListResponseDto");
  });

  it("角色响应 DTO 不包含生成列", () => {
    const dto = document.components.schemas["RoleResponseDto"] as {
      properties: Record<string, unknown>;
    };
    expect(dto.properties).not.toHaveProperty("roleKeySearch");
  });

  it("树形接口包含响应 schema", () => {
    expectArrayResponseRef("/sys-menus/tree", "get", "MenuResponseDto");
    expectArrayResponseRef("/sys-depts", "get", "DeptResponseDto");
  });

  it("日志接口包含响应 schema", () => {
    expectResponseRef(
      "/sys-logs/operations",
      "get",
      "OperationLogListResponseDto",
    );
    expectResponseRef("/sys-logs/logins", "get", "LoginLogListResponseDto");
    expectResponseRef(
      "/sys-logs/operations/{id}",
      "get",
      "OperationLogResponseDto",
    );
  });

  it("操作日志列表摘要不应包含大字段", () => {
    const summary = document.components.schemas["OperationLogSummaryDto"] as {
      properties: Record<string, unknown>;
    };
    const detail = document.components.schemas["OperationLogResponseDto"] as {
      properties: Record<string, unknown>;
    };

    expect(summary).toBeDefined();
    expect(detail).toBeDefined();

    expect(summary.properties).not.toHaveProperty("operationParam");
    expect(summary.properties).not.toHaveProperty("operationResult");
    expect(summary.properties).not.toHaveProperty("errorStack");
    expect(detail.properties).toHaveProperty("operationParam");
    expect(detail.properties).toHaveProperty("operationResult");
    expect(detail.properties).toHaveProperty("errorStack");

    const list = document.components.schemas[
      "OperationLogListResponseDto"
    ] as {
      properties: {
        rows: { items: { $ref: string } };
      };
    };
    expect(list.properties.rows.items.$ref).toBe(
      "#/components/schemas/OperationLogSummaryDto",
    );
  });

  it("角色响应应包含 isSystem 且声明为必填布尔值", () => {
    const role = document.components.schemas["RoleResponseDto"] as {
      properties: Record<string, { type?: string }>;
      required?: string[];
    };
    expect(role.properties["isSystem"]).toMatchObject({ type: "boolean" });
    expect(role.required).toContain("isSystem");
  });

  it("角色菜单 ID 响应应为字符串数组", () => {
    expect(getDataSchema("/sys-roles/{id}/menus", "get")).toEqual({
      type: "array",
      items: { type: "string" },
    });
  });

  it("BigInt 路径参数应声明为字符串", () => {
    for (const [path, operations] of Object.entries(document.paths)) {
      if (!path.includes("{id}")) continue;
      for (const [method, operation] of Object.entries(operations)) {
        const param = operation.parameters?.find(
          (item) => item.in === "path" && item.name === "id",
        );
        expect(param?.schema?.type, `${method.toUpperCase()} ${path}`).toBe(
          "string",
        );
      }
    }
  });

  it("健康检查包含存活/就绪响应 schema 与 503 错误响应", () => {
    expectResponseRef("/health/live", "get", "HealthLiveResponseDto");
    expectResponseRef("/health/ready", "get", "HealthResponseDto");
    // /health 是 /health/ready 的兼容别名
    expectResponseRef("/health", "get", "HealthResponseDto");

    for (const path of ["/health", "/health/ready"]) {
      expect(
        document.paths[path]?.["get"]?.responses?.["503"]?.content?.[
          "application/json"
        ]?.schema,
        `${path} 缺少 503 错误响应`,
      ).toEqual({ $ref: "#/components/schemas/ApiErrorResponse" });
    }
  });

  it("四个创建接口应声明可选 Idempotency-Key 请求头", () => {
    for (const path of [
      "/sys-users",
      "/sys-roles",
      "/sys-menus",
      "/sys-depts",
    ]) {
      const parameters = document.paths[path]?.["post"]?.parameters ?? [];
      const header = parameters.find(
        (parameter) =>
          parameter.name === "Idempotency-Key" &&
          parameter.in === "header",
      );
      expect(header, `POST ${path} 缺少 Idempotency-Key 参数`).toBeDefined();
      expect(header?.required).not.toBe(true);
      expect(header?.schema?.type).toBe("string");
      expect(header?.schema?.maxLength).toBe(128);
    }

    // 不做全接口强制：非创建接口不应声明该请求头
    const authHeaders = document.paths["/auth/login"]?.["post"]?.parameters ?? [];
    expect(
      authHeaders.some((parameter) => parameter.name === "Idempotency-Key"),
    ).toBe(false);
  });
});
