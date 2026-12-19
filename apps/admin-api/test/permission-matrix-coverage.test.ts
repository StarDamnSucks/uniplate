/**
 * @file 权限矩阵覆盖率门禁
 *
 * 背景（第五轮 P2-4）：`permission-matrix.spec.ts` 手工维护用例列表，
 * 新增一条受保护路由不会让任何测试变红，「矩阵 23 条 vs 受保护路由 36 条」
 * 的缺口只能靠人工审查发现。
 *
 * 本文件把「矩阵必须覆盖所有受保护路由」变成结构化门禁：
 * - 用源码扫描拿到控制器真实路由（与 route-permission-gate 共用扫描器）；
 * - 解析 `CASES` 字面量拿到矩阵已覆盖的 `METHOD path` 集合；
 * - 两者做差集，非空即失败。
 *
 * 白名单只允许「登录即可」的自服务接口（与 route-permission-gate 一致），
 * 避免用豁免清单把新路由悄悄放走。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

import {
  extractRouteDeclarations,
  type RouteDeclaration,
} from "./permission-decorator-scanner";

const API_ROOT = process.cwd();
const MATRIX_SPEC = path.join(
  API_ROOT,
  "test/integration/permission-matrix.spec.ts",
);

/** 仅需登录、不需要权限码的接口（与 route-permission-gate 白名单同步） */
const LOGIN_ONLY_ROUTES = new Set([
  "get /auth/me",
  "post /auth/change-password",
  "get /sys-menus/tree",
  "get /auth/export-data",
  "post /auth/delete-account",
]);

/** 递归收集目录下的 .ts 文件 */
function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) return collectTsFiles(fullPath);
    return fullPath.endsWith(".ts") ? [fullPath] : [];
  });
}

/** 把 `:id` 与模板变量统一为 `:id`，忽略参数名差异 */
function normalizePath(routePath: string): string {
  return routePath
    .replace(/\$\{MISSING_ID\}/g, ":id")
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, ":id");
}

/**
 * 从矩阵 spec 源码解析 `CASES` 里的 `METHOD path` 集合。
 *
 * 路径模板里的 `${MISSING_ID}` 统一归一化为 `:id`，与控制器路由写法对齐。
 */
export function extractMatrixRoutes(source: string): Set<string> {
  const start = source.indexOf("const CASES");
  const end = source.indexOf('describe("路由', start);
  const body = source.slice(start, end === -1 ? undefined : end);

  const routes = new Set<string>();
  const pattern =
    /\{\s*\n\s*name:\s*"[^"]+",\s*\n\s*method:\s*"(\w+)",\s*\n\s*path:\s*(`[^`]+`|"[^"]+")/g;
  for (const match of body.matchAll(pattern)) {
    const rawMethod = match[1];
    const rawPathArg = match[2];
    if (rawMethod === undefined || rawPathArg === undefined) continue;
    const method = rawMethod.toUpperCase();
    const rawPath = rawPathArg.replace(/[`"]/g, "");
    routes.add(`${method} ${normalizePath(rawPath)}`);
  }
  return routes;
}

/**
 * 收集所有 `*.module.ts` 中 controllers 数组声明的控制器类名。
 *
 * 控制器按领域拆分到各自的控制器模块后，不能再只读 controllers.module.ts；
 * 聚合模块只负责 imports，真正的控制器注册在各领域模块的 controllers 数组。
 */
function readRegisteredControllerNames(): Set<string> {
  const names = new Set<string>();
  for (const file of collectTsFiles(path.join(API_ROOT, "src"))) {
    if (!file.endsWith(".module.ts")) continue;
    const source = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    for (const block of source.matchAll(/controllers\s*:\s*\[([\s\S]*?)\]/g)) {
      const controllers = block[1];
      if (controllers === undefined) continue;
      for (const identifier of controllers.matchAll(
        /\b([A-Za-z_$][\w$]*)\b/g,
      )) {
        const name = identifier[1];
        if (name !== undefined) names.add(name);
      }
    }
  }
  return names;
}

/** 扫描真正注册进某个控制器模块的控制器路由 */
function readProtectedRoutes(): RouteDeclaration[] {
  // 只扫描真正注册的控制器，避免把未挂载的死代码也算成「必须有矩阵用例」。
  const registeredNames = readRegisteredControllerNames();

  return collectTsFiles(path.join(API_ROOT, "src"))
    .filter((file) => /@Controller\(/.test(readFileSync(file, "utf8")))
    .filter((file) => {
      const source = readFileSync(file, "utf8");
      const className = /export\s+class\s+([A-Za-z]+Controller)/.exec(source);
      const name = className?.[1];
      return name !== undefined && registeredNames.has(name);
    })
    .flatMap((file) =>
      extractRouteDeclarations(readFileSync(file, "utf8"), file),
    );
}

describe("权限矩阵覆盖率门禁", () => {
  const matrixRoutes = extractMatrixRoutes(readFileSync(MATRIX_SPEC, "utf8"));
  const protectedRoutes = readProtectedRoutes()
    .filter(
      (route) =>
        !route.isPublic &&
        !LOGIN_ONLY_ROUTES.has(`${route.method} ${route.fullPath}`),
    )
    .map(
      (route) =>
        `${route.method.toUpperCase()} ${normalizePath(route.fullPath)}`,
    );

  it("应能解析出矩阵用例与受保护路由", () => {
    // 解析失败（正则漂移）会退化成「两边都为空 → 差集为空」，必须显式拦住
    expect(matrixRoutes.size).toBeGreaterThan(20);
    expect(protectedRoutes.length).toBeGreaterThan(20);
  });

  it("每条受保护路由都必须在权限矩阵中有对应用例", () => {
    const missing = protectedRoutes.filter((route) => !matrixRoutes.has(route));
    expect(
      missing,
      `以下受保护路由不在 permission-matrix.spec.ts 的 CASES 中：\n${missing.join("\n")}`,
    ).toEqual([]);
  });

  it("矩阵中不应包含不存在的路由（防止重命名后留下死用例）", () => {
    const existing = new Set(protectedRoutes);
    const stale = [...matrixRoutes].filter((route) => !existing.has(route));
    expect(
      stale,
      `矩阵里存在已不存在的路由（请同步删除用例）：\n${stale.join("\n")}`,
    ).toEqual([]);
  });
});
