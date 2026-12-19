/**
 * @file 权限标识契约测试
 *
 * 校验控制器上声明的 @RequirePermissions 权限标识都能在 seed 中找到。
 * seed 中的菜单/按钮是角色授权的唯一来源，缺失的权限标识会导致
 * 非管理员角色无法被授权，接口返回 403（管理员因 isAdmin 直接放行，
 * 常规 E2E 用例无法发现此类问题）。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

/** 递归收集目录下的 .ts 文件 */
function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      return collectTsFiles(fullPath);
    }
    return fullPath.endsWith(".ts") ? [fullPath] : [];
  });
}

/** 从源码中提取全部权限标识（含 RequirePermissions / RequireAnyPermissions） */
function extractPermissions(source: string): string[] {
  const permissions: string[] = [];
  for (const match of source.matchAll(/@RequirePermissions\("([^"]+)"\)/g)) {
    if (match[1] !== undefined) permissions.push(match[1]);
  }

  for (const match of source.matchAll(/@RequireAnyPermissions\(([^)]*)\)/g)) {
    const args = match[1];
    if (args === undefined) continue;
    for (const quoted of args.matchAll(/"([^"]+)"/g)) {
      if (quoted[1] !== undefined) permissions.push(quoted[1]);
    }
  }
  return permissions;
}

describe("权限标识契约", () => {
  const apiRoot = process.cwd();
  const controllerFiles = collectTsFiles(path.join(apiRoot, "src"));
  const seedDir = path.resolve(
    apiRoot,
    "../../packages/database/prisma",
  );
  const seedPaths = [
    "seed-data.ts",
    "seed.ts",
    "seed-lib.ts",
    "seed-cache.ts",
  ].map((file) => path.join(seedDir, file));

  const usedPermissions = new Set(
    controllerFiles.flatMap((file) =>
      extractPermissions(readFileSync(file, "utf8")),
    ),
  );

  const seedPermissions = new Set(
    seedPaths
      .flatMap((file) =>
        [
          ...readFileSync(file, "utf8").matchAll(/permission:\s*"([^"]+)"/g),
        ].map((match) => match[1]),
      )
      .filter((permission): permission is string => permission !== undefined),
  );

  it("控制器应声明权限标识", () => {
    expect(usedPermissions.size).toBeGreaterThan(0);
  });

  it("控制器使用的权限标识必须全部在 seed 中定义", () => {
    const missing = [...usedPermissions]
      .filter((permission) => !seedPermissions.has(permission))
      .sort();
    expect(missing).toEqual([]);
  });

  it("seed 中定义的权限标识必须至少被一个控制器使用", () => {
    // 反向检查：避免 seed 遗留已下线接口的按钮权限，误导管理员授权
    const unused = [...seedPermissions]
      .filter((permission) => !usedPermissions.has(permission))
      .sort();
    expect(unused).toEqual([]);
  });
});
