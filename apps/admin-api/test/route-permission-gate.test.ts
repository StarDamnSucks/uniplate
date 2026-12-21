/**
 * @file 路由权限门禁：每条受保护路由必须声明权限装饰器
 *
 * 背景：permission-contract.test.ts 只校验「已声明的权限码存在于 seed」，
 * 新增一个漏写 @RequirePermissions 的接口不会被任何测试发现（守卫会因
 * 缺少元数据直接放行）。本文件补上「存在性」这一半门禁：
 *
 * - 每条路由必须显式属于以下之一：@Public、权限装饰器、或下方
 *   ALLOWED_WITHOUT_PERMISSION 白名单（仅登录可用的接口，需注明理由）；
 * - 白名单里的路由一旦消失也必须清理，避免留下失效豁免。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

import { extractRouteDeclarations } from "./permission-decorator-scanner";

/** 递归收集目录下的 .ts 文件 */
function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) return collectTsFiles(fullPath);
    return fullPath.endsWith(".ts") ? [fullPath] : [];
  });
}

/**
 * 仅需登录、无需权限码的接口白名单。
 *
 * 键为 `<method> <控制器前缀/路由>`；新增条目必须写明理由，
 * 否则无法判断是「设计如此」还是「漏写装饰器」。
 */
const ALLOWED_WITHOUT_PERMISSION: Record<string, string> = {
  "get /sys-menus/tree": "菜单树按当前用户角色过滤，仅需登录（服务端已裁剪）",
  "get /auth/me": "读取当前登录用户自身信息",
  "post /auth/change-password": "当前登录用户修改自己的密码",
  "get /auth/export-data": "当前登录用户导出自己的个人数据",
  "post /auth/delete-account": "当前登录用户注销自己的账号",
  "get /sys-feature-flags/evaluate": "评估当前登录用户自身的功能开关，仅需登录",
};

describe("路由权限门禁", () => {
  const apiRoot = process.cwd();
  const controllerFiles = collectTsFiles(path.join(apiRoot, "src")).filter(
    (file) => /@Controller\(/.test(readFileSync(file, "utf8")),
  );

  const routes = controllerFiles.flatMap((file) =>
    extractRouteDeclarations(readFileSync(file, "utf8"), file),
  );

  it("应能扫描到全部控制器路由", () => {
    expect(controllerFiles.length).toBeGreaterThan(0);
    expect(routes.length).toBeGreaterThan(30);
  });

  it("每条非 @Public 路由都必须声明权限装饰器或进入白名单", () => {
    const missing = routes
      .filter(
        (route) =>
          !route.isPublic &&
          route.permissions.length === 0 &&
          route.anyPermissions.length === 0,
      )
      .map((route) => `${route.method} ${route.fullPath}`)
      .filter((key) => !(key in ALLOWED_WITHOUT_PERMISSION));

    expect(missing).toEqual([]);
  });

  it("白名单中的路由必须真实存在", () => {
    const existing = new Set(
      routes.map((route) => `${route.method} ${route.fullPath}`),
    );
    const stale = Object.keys(ALLOWED_WITHOUT_PERMISSION).filter(
      (key) => !existing.has(key),
    );
    expect(stale).toEqual([]);
  });

  it("权限装饰器不允许空权限码", () => {
    const empty = routes
      .filter(
        (route) =>
          !route.isPublic &&
          (route.permissions.includes("") || route.anyPermissions.includes("")),
      )
      .map((route) => route.fullPath);
    expect(empty).toEqual([]);
  });
});
