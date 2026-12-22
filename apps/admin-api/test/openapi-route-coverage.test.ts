/**
 * @file OpenAPI 路由覆盖门禁
 *
 * 背景：check-swagger-drift.mjs 只能发现「已收录的接口在文档里变了」，
 * 新增控制器路由却完全没进 OpenAPI 时仍会通过。本文件把
 * 「每条已注册控制器路由必须出现在 OpenAPI paths 中」变成门禁：
 *
 * - 复用源码路由扫描器拿到真正挂载的控制器路由；
 * - 与 api-swagger.json 的 paths + HTTP method 做差集；
 * - 有意不进 OpenAPI 的路由必须进入白名单并写明理由；
 * - 白名单条目必须真实存在且确实未被收录，失效豁免同样失败。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readRegisteredControllerRoutes,
  type RouteDeclaration,
} from "./permission-decorator-scanner";

/** OpenAPI 文档中与路由覆盖检查相关的结构 */
interface OpenApiDocument {
  paths?: Record<string, Record<string, unknown>>;
}

/** OpenAPI PathItem 上合法的 HTTP 方法（排除 parameters/summary 等字段） */
const HTTP_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);

/**
 * 有意不进入 OpenAPI 的路由白名单。
 *
 * 键为 `<method> <OpenAPI 路径>`；新增条目必须写明理由，
 * 否则无法判断是「有意排除」还是「漏写 Swagger 装饰器」。
 */
const ALLOWED_OUT_OF_OPENAPI: Record<string, string> = {
  "get /metrics": "Prometheus 文本指标端点，@ApiExcludeController 有意排除",
  "post /metrics/web-vitals":
    "浏览器 Web Vitals 埋点上报端点，与 /metrics 同控制器有意排除",
};

/** 把控制器路由的 `:param` 写法归一化为 OpenAPI 的 `{param}` 写法 */
function toOpenApiPath(routePath: string): string {
  return routePath.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}");
}

/** 从 OpenAPI 文档收集 `method path` operation 集合 */
function collectOpenApiOperations(document: OpenApiDocument): Set<string> {
  const operations = new Set<string>();
  for (const [routePath, pathItem] of Object.entries(document.paths ?? {})) {
    for (const method of Object.keys(pathItem ?? {})) {
      const normalizedMethod = method.toLowerCase();
      if (HTTP_METHODS.has(normalizedMethod)) {
        operations.add(`${normalizedMethod} ${routePath}`);
      }
    }
  }
  return operations;
}

/** 统一的 `method path` 键（控制器路由转 OpenAPI 写法） */
function routeKey(route: RouteDeclaration): string {
  return `${route.method.toLowerCase()} ${toOpenApiPath(route.fullPath)}`;
}

describe("OpenAPI 路由覆盖门禁", () => {
  const apiRoot = process.cwd();
  const document = JSON.parse(
    readFileSync(resolve(apiRoot, "../../api-swagger.json"), "utf8"),
  ) as OpenApiDocument;
  const routes = readRegisteredControllerRoutes(apiRoot);
  const openApiOperations = collectOpenApiOperations(document);

  it("应能扫描到已注册控制器路由与 OpenAPI operation", () => {
    expect(routes.length).toBeGreaterThan(30);
    expect(openApiOperations.size).toBeGreaterThan(30);
  });

  it("每条已注册控制器路由都必须出现在 OpenAPI 中或进入白名单", () => {
    const missing = routes
      .map(routeKey)
      .filter(
        (key) =>
          !openApiOperations.has(key) && !(key in ALLOWED_OUT_OF_OPENAPI),
      );
    expect(
      missing,
      `以下控制器路由未收录到 api-swagger.json（请补 Swagger 装饰器后运行 pnpm gen:swagger，或确认后加入白名单）：\n${missing.join("\n")}`,
    ).toEqual([]);
  });

  it("白名单条目必须真实存在", () => {
    const existing = new Set(routes.map(routeKey));
    const stale = Object.keys(ALLOWED_OUT_OF_OPENAPI).filter(
      (key) => !existing.has(key),
    );
    expect(
      stale,
      `白名单存在失效豁免（路由已不存在，请删除）：\n${stale.join("\n")}`,
    ).toEqual([]);
  });

  it("白名单条目不得已被 OpenAPI 收录", () => {
    const stale = Object.keys(ALLOWED_OUT_OF_OPENAPI).filter((key) =>
      openApiOperations.has(key),
    );
    expect(
      stale,
      `白名单存在失效豁免（路由已进入 OpenAPI，请删除）：\n${stale.join("\n")}`,
    ).toEqual([]);
  });

  it("白名单条目必须写明理由", () => {
    const missingReason = Object.entries(ALLOWED_OUT_OF_OPENAPI)
      .filter(([, reason]) => reason.trim().length === 0)
      .map(([key]) => key);
    expect(missingReason).toEqual([]);
  });
});
