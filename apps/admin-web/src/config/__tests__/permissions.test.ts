/**
 * @file 权限码单一来源与路由一致性测试
 *
 * 1. 非测试源码的功能位不得出现权限码字符串（只能引用 PERMISSIONS）；
 *    注释与自然语言提示（如“需要 system:user:reset 权限”）不在扫描范围。
 * 2. PERMISSIONS / PAGE_PERMISSIONS 必须与独立维护的后端契约清单一致。
 * 3. routes.tsx 的实际 `path` 嵌套与页面守卫权限必须与 PAGE_PERMISSIONS 一致。
 * 4. 每个 PAGE_PERMISSIONS 路径都必须有对应 page.tsx 与静态 ROUTE_META。
 */
import { describe, expect, it } from "vitest";
import ts from "typescript";

import { ROUTE_META } from "@/navigation/route-meta";

import { PAGE_PERMISSIONS, PERMISSIONS } from "../permissions";

/** 非测试源码（raw 文本） */
const SOURCES = import.meta.glob(
  [
    "/src/**/*.{ts,tsx}",
    "!/src/**/__tests__/**",
    "!/src/config/permissions.ts",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

/**
 * 独立维护的后端权限契约清单
 *
 * 故意不从 PERMISSIONS 推导：常量表被改错时这里必须红灯。
 * 来源：packages/database/prisma/seed-data.ts 与 controllers 的
 * `@RequirePermissions`。
 */
const EXPECTED_PERMISSIONS = [
  "system:user:list",
  "system:user:add",
  "system:user:edit",
  "system:user:remove",
  "system:user:reset",
  "system:role:list",
  "system:role:add",
  "system:role:edit",
  "system:role:remove",
  "system:role:grant",
  "system:menu:list",
  "system:menu:add",
  "system:menu:edit",
  "system:menu:remove",
  "system:dept:list",
  "system:dept:add",
  "system:dept:edit",
  "system:dept:remove",
  "system:flag:list",
  "system:flag:add",
  "system:flag:edit",
  "system:flag:remove",
  "monitor:operlog:list",
  "monitor:operlog:remove",
  "monitor:logininfor:list",
  "monitor:logininfor:remove",
] as const;

/** 独立维护的页面级权限契约 */
const EXPECTED_PAGE_PERMISSIONS: Record<string, string> = {
  "/system/users": "system:user:list",
  "/system/roles": "system:role:list",
  "/system/menus": "system:menu:list",
  "/system/depts": "system:dept:list",
  "/system/feature-flags": "system:flag:list",
  "/system/logs/operation": "monitor:operlog:list",
  "/system/logs/login": "monitor:logininfor:list",
};

/** 完整权限码（用于区分功能值与该码出现在自然语言/注释中） */
const PERMISSION_EXACT =
  /^(?:system|monitor):[a-z][a-z0-9]*(?::[a-z][a-z0-9]*)+$/;

/**
 * 提取源码里作为完整字符串值使用的权限码
 *
 * 使用 AST 读取 StringLiteral / NoSubstitutionTemplateLiteral：
 * 注释不会进入 AST；`"如 system:menu:add"` 这类自然语言也不会命中。
 */
export function collectRawPermissionCodes(
  source: string,
  fileName = "permissions-scan.tsx",
): string[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const codes = new Set<string>();

  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      PERMISSION_EXACT.test(node.text)
    ) {
      codes.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...codes];
}

/** 读取 JSX 开标签上的字符串属性 */
function readStringAttribute(
  opening: ts.JsxOpeningLikeElement,
  name: string,
): string | null {
  for (const property of opening.attributes.properties) {
    if (
      ts.isJsxAttribute(property) &&
      property.name.getText() === name &&
      property.initializer &&
      ts.isStringLiteral(property.initializer)
    ) {
      return property.initializer.text;
    }
  }
  return null;
}

interface RouteGuard {
  page: string;
  permission: string;
}

/** 从 `{...lazyElement(Page, PAGE_PERMISSIONS["/path"])}` 读取页面与权限码 */
function readRouteGuard(opening: ts.JsxOpeningLikeElement): RouteGuard | null {
  for (const property of opening.attributes.properties) {
    if (!ts.isJsxSpreadAttribute(property)) continue;
    const call = property.expression;
    if (!ts.isCallExpression(call)) continue;
    if (
      !ts.isIdentifier(call.expression) ||
      call.expression.text !== "lazyElement"
    ) {
      continue;
    }
    const page = call.arguments[0];
    const guard = call.arguments[1];
    if (!page || !ts.isIdentifier(page)) continue;
    if (!guard || !ts.isElementAccessExpression(guard)) continue;
    if (
      !ts.isIdentifier(guard.expression) ||
      guard.expression.text !== "PAGE_PERMISSIONS"
    ) {
      continue;
    }
    const argument = guard.argumentExpression;
    if (!ts.isStringLiteral(argument)) continue;
    return {
      page: page.text,
      permission:
        PAGE_PERMISSIONS[argument.text as keyof typeof PAGE_PERMISSIONS] ??
        `__UNKNOWN_PERMISSION__:${argument.text}`,
    };
  }
  return null;
}

/** 收集 `const X = lazy(() => import("./pages/.../page"))` */
function collectLazyPages(sourceFile: ts.SourceFile): Map<string, string> {
  const pages = new Map<string, string>();

  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "lazy"
    ) {
      const factory = node.initializer.arguments[0];
      if (
        factory &&
        ts.isArrowFunction(factory) &&
        ts.isCallExpression(factory.body)
      ) {
        const importCall = factory.body;
        if (
          importCall.expression.kind === ts.SyntaxKind.ImportKeyword &&
          importCall.arguments[0] &&
          ts.isStringLiteral(importCall.arguments[0])
        ) {
          pages.set(node.name.text, importCall.arguments[0].text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return pages;
}

/** 页面模块路径 → 路由路径（./pages/system/users/page → /system/users） */
function toPagePath(modulePath: string | undefined): string {
  const match = modulePath ? /^\.\/pages(\/.+)\/page$/.exec(modulePath) : null;
  return match?.[1] ?? `__UNKNOWN_PAGE__:${modulePath ?? "unknown"}`;
}

/** 拼接父子路由路径 */
function joinRoutePath(parent: string, child: string): string {
  if (child.startsWith("/")) return child.replace(/\/+$/, "") || "/";
  const base = parent === "/" ? "" : parent.replace(/\/+$/, "");
  return `${base}/${child}`.replace(/\/+$/, "") || "/";
}

/**
 * 从 routes.tsx 提取真实 `<Route path>` 嵌套与页面守卫权限
 *
 * 使用 TypeScript AST，注释掉的 Route 不会被误判。
 */
export function extractRoutePermissions(
  source: string,
): Array<{ path: string; pagePath: string; permission: string }> {
  const sourceFile = ts.createSourceFile(
    "routes.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const lazyPages = collectLazyPages(sourceFile);
  const routes: Array<{
    path: string;
    pagePath: string;
    permission: string;
  }> = [];

  const visit = (node: ts.Node, parentPath: string) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (opening.tagName.getText(sourceFile) === "Route") {
        const path = readStringAttribute(opening, "path");
        const fullPath = path ? joinRoutePath(parentPath, path) : parentPath;
        const guard = readRouteGuard(opening);
        if (guard) {
          routes.push({
            path: fullPath,
            pagePath: toPagePath(lazyPages.get(guard.page)),
            permission: guard.permission,
          });
        }

        if (ts.isJsxElement(node)) {
          for (const child of node.children) visit(child, fullPath);
        }
        return;
      }
    }
    ts.forEachChild(node, (child) => visit(child, parentPath));
  };

  visit(sourceFile, "/");
  return routes;
}

/** 校验路由/页面表与实际权限表一致；注入错误码时返回差异 */
export function findRoutePermissionMismatches(
  routes: Array<{ path: string; pagePath?: string; permission: string }>,
  expected: Record<string, string>,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const route of routes) {
    seen.add(route.path);
    if (route.pagePath && route.pagePath !== route.path) {
      problems.push(`${route.path}: 使用页面 ${route.pagePath}，与路由不一致`);
    }
    if (expected[route.path] === undefined) {
      problems.push(`${route.path}: 未在 PAGE_PERMISSIONS 登记`);
    } else if (expected[route.path] !== route.permission) {
      problems.push(
        `${route.path}: 路由使用 ${route.permission}，应为 ${expected[route.path]}`,
      );
    }
  }

  for (const path of Object.keys(expected)) {
    if (!seen.has(path)) problems.push(`${path}: routes.tsx 未使用该权限`);
  }
  return problems;
}

describe("权限码单一来源", () => {
  it("PERMISSIONS 必须与后端契约清单完全一致", () => {
    expect([...Object.values(PERMISSIONS)].sort()).toEqual(
      [...EXPECTED_PERMISSIONS].sort(),
    );
    expect(new Set(Object.values(PERMISSIONS)).size).toBe(
      EXPECTED_PERMISSIONS.length,
    );
  });

  it("PAGE_PERMISSIONS 必须与独立契约一致且引用已知权限码", () => {
    expect(PAGE_PERMISSIONS).toEqual(EXPECTED_PAGE_PERMISSIONS);
    const known = new Set(Object.values(PERMISSIONS));
    for (const code of Object.values(PAGE_PERMISSIONS)) {
      expect(known.has(code)).toBe(true);
    }
  });

  it("功能位不得出现权限码字符串，注释/自然语言不算", () => {
    expect(collectRawPermissionCodes('const x = "system:user:list";')).toEqual([
      "system:user:list",
    ]);
    expect(collectRawPermissionCodes('// "system:user:list"')).toEqual([]);
    expect(
      collectRawPermissionCodes(
        'const x = <Foo>bar; const y = "system:user:list";',
        "sample.ts",
      ),
    ).toEqual(["system:user:list"]);
    expect(
      collectRawPermissionCodes('const tip = "如 system:menu:add";'),
    ).toEqual([]);
    const offenders = Object.entries(SOURCES).flatMap(([file, source]) =>
      collectRawPermissionCodes(source, file).map((code) => `${file}: ${code}`),
    );
    expect(offenders).toEqual([]);
  });

  it("routes.tsx 的实际路由与页面权限必须一致", () => {
    const routesSource = SOURCES["/src/routes.tsx"];
    expect(routesSource).toBeTruthy();
    if (!routesSource) throw new Error("缺少 /src/routes.tsx 源码");
    const routes = extractRoutePermissions(routesSource);
    expect(routes.length).toBe(7);
    expect(
      findRoutePermissionMismatches(routes, EXPECTED_PAGE_PERMISSIONS),
    ).toEqual([]);
  });

  it("注入错误路由路径或权限码时提取链路必须失败", () => {
    const brokenRoutes = `
      const UsersPage = lazy(() => import("./pages/system/users/page"));
      const DeptsPage = lazy(() => import("./pages/system/depts/page"));
      <Routes>
        <Route path="/">
          <Route path="system">
            <Route
              path="accounts"
              {...lazyElement(UsersPage, PAGE_PERMISSIONS["/system/users"])}
            />
            {/* <Route path="depts" {...lazyElement(DeptsPage, PAGE_PERMISSIONS["/system/depts"])} /> */}
          </Route>
        </Route>
      </Routes>
    `;
    const routes = extractRoutePermissions(brokenRoutes);
    expect(routes).toEqual([
      {
        path: "/system/accounts",
        pagePath: "/system/users",
        permission: "system:user:list",
      },
    ]);
    expect(
      findRoutePermissionMismatches(routes, EXPECTED_PAGE_PERMISSIONS),
    ).toEqual([
      "/system/accounts: 使用页面 /system/users，与路由不一致",
      "/system/accounts: 未在 PAGE_PERMISSIONS 登记",
      "/system/users: routes.tsx 未使用该权限",
      "/system/roles: routes.tsx 未使用该权限",
      "/system/menus: routes.tsx 未使用该权限",
      "/system/depts: routes.tsx 未使用该权限",
      "/system/feature-flags: routes.tsx 未使用该权限",
      "/system/logs/operation: routes.tsx 未使用该权限",
      "/system/logs/login: routes.tsx 未使用该权限",
    ]);
  });

  it("每个 PAGE_PERMISSIONS 路径都有 page.tsx 与静态兜底标题", () => {
    const pagePaths = Object.keys(SOURCES)
      .filter((file) => file.endsWith("/page.tsx"))
      .map((file) => /^\/src\/pages(\/.+)\/page\.tsx$/.exec(file)?.[1])
      .filter((path): path is string => Boolean(path?.startsWith("/system/")));

    expect(new Set(pagePaths)).toEqual(new Set(Object.keys(PAGE_PERMISSIONS)));
    for (const path of Object.keys(PAGE_PERMISSIONS)) {
      expect(ROUTE_META[path]?.title).toBeTruthy();
    }
  });
});
