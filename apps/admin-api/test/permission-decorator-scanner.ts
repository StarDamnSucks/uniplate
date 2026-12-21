/**
 * @file 路由权限装饰器扫描器
 *
 * 提供给「新路由必须声明权限」的门禁用例：扫描控制器源码，
 * 提取每个路由声明及其权限装饰器 / @Public 标记。
 *
 * 用源码扫描而不是运行时反射，是因为门禁必须能在没有任何
 * 数据库/应用实例的情况下跑通（单测/CI quality job）。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

/** 单个路由装饰器声明 */
export interface RouteDeclaration {
  /** 控制器类名所在文件 */
  file: string;
  /** 控制器基础路径（@Controller("xxx")） */
  controllerPath: string;
  /** HTTP 方法（小写） */
  method: string;
  /** 路由路径（不含控制器前缀，可能为空字符串） */
  path: string;
  /** 带控制器前缀的完整路径 */
  fullPath: string;
  /** 是否标记为 @Public */
  isPublic: boolean;
  /** @RequirePermissions 声明的权限（AND 语义） */
  permissions: string[];
  /** @RequireAnyPermissions 声明的权限（OR 语义） */
  anyPermissions: string[];
  /** 路由所在的源行号（1 基） */
  line: number;
}

const ROUTE_DECORATOR = /^@(Get|Post|Put|Patch|Delete|Options|Head|All)\((.*)\)$/;

/** 去掉块注释与行注释，避免被注释掉的装饰器影响判断 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** 统计一行中小括号的净增量（用于识别多行装饰器参数） */
function parenDelta(text: string): number {
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
  }
  return depth;
}

/** 提取装饰器参数中的字符串字面量 */
function quotedArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1])
    .filter((arg): arg is string => arg !== undefined);
}

/**
 * 把装饰器里的路径参数展开为具体路径列表。
 *
 * Nest 允许 `@Get(["health", "health/ready"])` 这样的数组写法一次声明
 * 多条路由；只取第一个字面量会让门禁漏掉其余路径。
 */
function decoratorPaths(argsText: string): string[] {
  const paths = quotedArgs(argsText);
  return paths.length > 0 ? paths : [""];
}

/** 拼接控制器前缀与路由路径，去掉多余斜杠 */
function joinRoutePath(controllerPath: string, routePath: string): string {
  const segments = [controllerPath, routePath]
    .flatMap((segment) => segment.split("/"))
    .filter((segment) => segment.length > 0);
  return `/${segments.join("/")}`;
}

/**
 * 从控制器源码中提取全部路由声明。
 *
 * 装饰器块以「连续装饰器行 + 第一个非装饰器行」为单位识别，
 * 参数中的 `@Body()` 等同名装饰器会被当作独立块忽略（没有路由装饰器）。
 *
 * @param source - 控制器源码
 * @param file - 文件名，仅用于报错定位
 * @returns 路由声明列表
 */
export function extractRouteDeclarations(
  source: string,
  file: string,
): RouteDeclaration[] {
  const lines = stripComments(source).split("\n");
  const declarations: RouteDeclaration[] = [];

  const controllerMatch = /@Controller\(([^)]*)\)/.exec(lines.join("\n"));
  const controllerPaths = controllerMatch
    ? decoratorPaths(controllerMatch[1] ?? "")
    : [""];

  /** 当前装饰器块中的完整装饰器文本 */
  let block: string[] = [];
  /** 正在累积的多行装饰器文本 */
  let pending: string | null = null;
  /** 正在累积的装饰器括号深度 */
  let depth = 0;
  /** 当前装饰器块的起始行号 */
  let blockStart = 0;

  const flush = () => {
    if (block.length === 0) return;
    const routeIndex = block.findIndex((text) => ROUTE_DECORATOR.test(text));
    if (routeIndex >= 0) {
      const decorator = block[routeIndex];
      const matched =
        decorator === undefined ? null : ROUTE_DECORATOR.exec(decorator);
      const method = matched?.[1];
      if (matched !== null && method !== undefined) {
        const routeArgs = matched[2] ?? "";
        const permissionDecorator = block.find((text) =>
          text.startsWith("@RequirePermissions("),
        );
        const anyDecorator = block.find((text) =>
          text.startsWith("@RequireAnyPermissions("),
        );
        const routePaths = decoratorPaths(routeArgs);
        for (const controllerPath of controllerPaths) {
          for (const routePath of routePaths) {
            declarations.push({
              file,
              controllerPath,
              method: method.toLowerCase(),
              path: routePath,
              fullPath: joinRoutePath(controllerPath, routePath),
              isPublic: block.some((text) => text.startsWith("@Public()")),
              permissions: permissionDecorator
                ? quotedArgs(permissionDecorator)
                : [],
              anyPermissions: anyDecorator ? quotedArgs(anyDecorator) : [],
              line: blockStart + routeIndex,
            });
          }
        }
      }
    }
    block = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const text = raw.trim();

    if (pending !== null) {
      pending += text;
      depth += parenDelta(text);
      if (depth <= 0) {
        block.push(pending);
        pending = null;
        depth = 0;
      }
      continue;
    }

    if (text === "") continue;

    if (text.startsWith("@")) {
      if (block.length === 0) blockStart = index + 1;
      depth = parenDelta(text);
      if (depth > 0) {
        pending = text;
      } else {
        depth = 0;
        block.push(text);
      }
      continue;
    }

    // 非装饰器行：装饰器块结束，附着到下面的声明上
    flush();
  }
  flush();

  return declarations;
}

/** 递归收集目录下的 .ts 文件 */
export function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = path.join(dir, entry);
    if (statSync(fullPath).isDirectory()) return collectTsFiles(fullPath);
    return fullPath.endsWith(".ts") ? [fullPath] : [];
  });
}

/**
 * 收集所有 `*.module.ts` 中 controllers 数组声明的控制器类名。
 *
 * 控制器按领域拆分到各自的控制器模块后，不能只读 controllers.module.ts；
 * 聚合模块只负责 imports，真正的控制器注册在各领域模块的 controllers 数组。
 */
export function readRegisteredControllerNames(apiRoot: string): Set<string> {
  const names = new Set<string>();
  for (const file of collectTsFiles(path.join(apiRoot, "src"))) {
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

/**
 * 扫描真正注册进某个控制器模块的控制器路由。
 *
 * 只扫描已挂载的控制器，避免把未挂载的死代码也算进覆盖门禁。
 */
export function readRegisteredControllerRoutes(
  apiRoot: string,
): RouteDeclaration[] {
  const registeredNames = readRegisteredControllerNames(apiRoot);

  return collectTsFiles(path.join(apiRoot, "src"))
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
