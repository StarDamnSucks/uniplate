#!/usr/bin/env node
/**
 * @file 控制器注册与模块作用域门禁
 *
 * 扫描 admin-api 下所有 `*.module.ts` 的 `@Module({...})` 声明与
 * `*.controller.ts` 的 `@Controller` 类，校验：
 * - 每个控制器恰好在一个模块的 controllers 数组中注册；
 * - 注册控制器的模块按域拆分：只允许导入控制器所属领域的 system-core
 *   领域模块，禁止导入聚合 `SystemModule`（它导出全部领域，会让任意控制器
 *   注入任意 Service）；
 * - 控制器构造函数注入的依赖必须在本模块 providers 或所导入模块的 exports
 *   可见（基础设施模块如 ServerCoreModule 不计入业务领域限制）；
 * - 文件布局按 `apps/admin-api/src/<...>/<domain>/*.controller.ts` 对应
 *   `packages/system-core/src/<domain>/*.module.ts`，预期路径缺失时失败。
 */
import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

import { isMainModule, repoRoot, walk } from "./lib/repo.mjs";

const SKIP_DIRS = new Set(["node_modules", "__tests__", "dist", "coverage"]);

/** @param {string} source @param {string} fileName */
function parseSourceFile(source, fileName) {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

/** 读取类声明上的装饰器名字列表 @param {ts.ClassDeclaration} node */
function classDecoratorNames(node) {
  const decorators = ts.canHaveDecorators(node)
    ? ts.getDecorators(node) ?? []
    : [];
  return decorators.map((decorator) => {
    const expression = decorator.expression;
    if (ts.isCallExpression(expression)) {
      if (ts.isIdentifier(expression.expression)) {
        return expression.expression.text;
      }
      if (ts.isPropertyAccessExpression(expression.expression)) {
        return expression.expression.name.text;
      }
      return null;
    }
    return ts.isIdentifier(expression) ? expression.text : null;
  });
}

/**
 * 提取源码里带 `@Controller` 装饰器的类名
 *
 * 用 TypeScript AST，避免「从 @Controller 起找下一个 export class」串到
 * 后面的 DTO，也能识别 `class X {}` + `export { X }` 的写法。
 *
 * @param {string} source - 源码
 * @param {string} [fileName] - 用于选择解析模式
 * @returns {Set<string>}
 */
export function extractControllerClasses(
  source,
  fileName = "controller.ts",
) {
  const sourceFile = parseSourceFile(source, fileName);
  const found = new Set();

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      if (classDecoratorNames(node).includes("Controller")) {
        found.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

/**
 * 展开数组元素里的标识符（用于 imports/controllers/providers/exports）
 *
 * @param {ts.Expression} element - 数组元素
 * @returns {string[]}
 */
function collectElementTokens(element) {
  if (ts.isIdentifier(element)) return [element.text];
  if (ts.isPropertyAccessExpression(element)) {
    return collectElementTokens(element.expression);
  }
  if (ts.isCallExpression(element)) {
    return collectElementTokens(element.expression);
  }
  if (ts.isSpreadAssignment(element)) {
    return collectElementTokens(element.expression);
  }
  if (ts.isObjectLiteralExpression(element)) {
    return element.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) {
        return collectElementTokens(property.initializer);
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return [property.name.text];
      }
      return [];
    });
  }
  return [];
}

/**
 * 提取源码里所有 `@Module({...})` 模块声明
 *
 * @param {string} source - 源码
 * @param {string} [fileName] - 用于解析
 * @returns {Array<{ name: string, imports: string[], controllers: string[], providers: string[], exports: string[] }>}
 */
export function extractModuleDeclarations(source, fileName = "module.ts") {
  const sourceFile = parseSourceFile(source, fileName);
  const modules = [];

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (!ts.isClassDeclaration(node) || !node.name) {
      ts.forEachChild(node, visit);
      return;
    }
    const decorators = ts.canHaveDecorators(node)
      ? ts.getDecorators(node) ?? []
      : [];
    const moduleDecorator = decorators.find((decorator) => {
      const expression = decorator.expression;
      return (
        ts.isCallExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === "Module"
      );
    });
    if (!moduleDecorator) {
      ts.forEachChild(node, visit);
      return;
    }
    const call = moduleDecorator.expression;
    const argument = ts.isCallExpression(call) ? call.arguments[0] : null;
    const result = {
      name: node.name.text,
      imports: [],
      controllers: [],
      providers: [],
      exports: [],
    };
    if (argument && ts.isObjectLiteralExpression(argument)) {
      for (const property of argument.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const propertyName = ts.isIdentifier(property.name)
          ? property.name.text
          : ts.isStringLiteral(property.name)
            ? property.name.text
            : null;
        if (!(propertyName in result)) continue;
        if (ts.isArrayLiteralExpression(property.initializer)) {
          result[propertyName] = property.initializer.elements.flatMap(
            collectElementTokens,
          );
        }
      }
    }
    modules.push(result);
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return modules;
}

/**
 * 提取所有 `@Controller` 类构造函数注入的依赖 token
 *
 * @param {string} source - 源码
 * @param {string} [fileName] - 用于解析
 * @returns {Map<string, string[]>}
 */
export function extractControllerDependencies(
  source,
  fileName = "controller.ts",
) {
  const sourceFile = parseSourceFile(source, fileName);
  const dependencies = new Map();

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isClassDeclaration(node) &&
      node.name &&
      classDecoratorNames(node).includes("Controller")
    ) {
      const deps = [];
      for (const member of node.members) {
        if (!ts.isConstructorDeclaration(member)) continue;
        for (const parameter of member.parameters) {
          const paramDecorators = ts.canHaveDecorators(parameter)
            ? ts.getDecorators(parameter) ?? []
            : [];
          let token = null;
          for (const decorator of paramDecorators) {
            const expression = decorator.expression;
            if (
              ts.isCallExpression(expression) &&
              ts.isIdentifier(expression.expression) &&
              expression.expression.text === "Inject"
            ) {
              const injectToken = expression.arguments[0];
              if (injectToken && ts.isIdentifier(injectToken)) {
                token = injectToken.text;
              } else if (
                injectToken &&
                (ts.isStringLiteral(injectToken) ||
                  ts.isNoSubstitutionTemplateLiteral(injectToken))
              ) {
                token = injectToken.text;
              }
            }
          }
          if (
            !token &&
            parameter.type &&
            ts.isTypeReferenceNode(parameter.type) &&
            ts.isIdentifier(parameter.type.typeName)
          ) {
            token = parameter.type.typeName.text;
          }
          if (token && !deps.includes(token)) deps.push(token);
        }
      }
      dependencies.set(node.name.text, deps);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return dependencies;
}

/**
 * 计算未注册/悬空控制器
 *
 * @param {Set<string>} found - 源码里的控制器类名
 * @param {Iterable<string>} registered - 注册的类名（保留重复）
 * @returns {{ missing: string[], dangling: string[], duplicates: string[] }}
 */
export function findRegistrationIssues(found, registered) {
  const list = [...registered];
  const registeredSet = new Set(list);
  const seen = new Set();
  const duplicates = [];
  for (const name of list) {
    if (seen.has(name) && !duplicates.includes(name)) duplicates.push(name);
    seen.add(name);
  }
  return {
    missing: [...found].filter((name) => !registeredSet.has(name)),
    // 注册数组里只应出现真实的 @Controller 类；不按后缀猜，改名后的残留也要报
    dangling: [...registeredSet].filter((name) => !found.has(name)),
    duplicates,
  };
}

/**
 * 检查控制器模块的领域隔离与依赖可见性
 *
 * @param {object} input
 * @param {Array<{ name: string, file: string, imports: string[], controllers: string[], providers: string[], exports: string[] }>} input.modules - admin-api 模块声明
 * @param {Array<{ name: string, file: string, dependencies: string[] }>} input.controllers - 控制器声明
 * @param {Map<string, Iterable<string>>} input.externalExports - 外部模块名 → exports token
 * @param {Map<string, Iterable<string>>} input.domainModules - 领域目录名 → system-core 领域模块名
 * @param {Set<string> | string[]} [input.aggregateModules] - system-core 聚合模块（禁止导入）
 * @returns {string[]} 问题列表
 */
export function findControllerScopeIssues(input) {
  const {
    modules,
    controllers,
    externalExports,
    domainModules,
    aggregateModules = [],
  } = input;
  const issues = [];
  const controllerByName = new Map();
  for (const controller of controllers) {
    controllerByName.set(controller.name, controller);
  }
  const moduleFiles = new Map();
  for (const mod of modules) {
    const existing = moduleFiles.get(mod.name);
    if (existing) {
      issues.push(
        `模块类名重复声明：${mod.name}（${existing}、${mod.file}）`,
      );
    } else {
      moduleFiles.set(mod.name, mod.file);
    }
  }

  const registered = modules.flatMap((mod) => mod.controllers);
  const { missing, dangling, duplicates } = findRegistrationIssues(
    new Set(controllerByName.keys()),
    registered,
  );
  for (const name of missing) issues.push(`未注册 controller：${name}`);
  for (const name of dangling) {
    issues.push(`悬空 controller：${name}（并非 @Controller 类）`);
  }
  for (const name of duplicates) issues.push(`重复注册 controller：${name}`);

  const localExports = new Map(modules.map((mod) => [mod.name, mod.exports]));
  const aggregate = new Set(aggregateModules);
  const allDomainModules = new Set();
  for (const names of domainModules.values()) {
    for (const name of names) allDomainModules.add(name);
  }

  const exportedTokenCache = new Map();

  /**
   * 收集模块对外导出的 Service token，穿透 re-export 的模块
   *
   * @param {string} moduleName - 模块类名
   * @param {Set<string>} [seen] - 递归路径上的模块（防止循环导出）
   * @returns {Set<string>}
   */
  function collectExportedTokens(moduleName, seen = new Set()) {
    if (seen.has(moduleName)) return new Set();
    if (seen.size === 0 && exportedTokenCache.has(moduleName)) {
      return exportedTokenCache.get(moduleName);
    }
    const exported =
      localExports.get(moduleName) ?? externalExports.get(moduleName);
    if (!exported) return new Set();
    const nextSeen = new Set(seen);
    nextSeen.add(moduleName);
    const tokens = new Set();
    for (const token of exported) {
      if (localExports.has(token) || externalExports.has(token)) {
        for (const nested of collectExportedTokens(token, nextSeen)) {
          tokens.add(nested);
        }
      } else {
        tokens.add(token);
      }
    }
    if (seen.size === 0) exportedTokenCache.set(moduleName, tokens);
    return tokens;
  }

  for (const mod of modules) {
    if (mod.controllers.length === 0) continue;

    for (const name of mod.imports) {
      if (aggregate.has(name)) {
        issues.push(
          `控制器模块 ${mod.name} 不允许导入聚合模块 ${name}（应按域导入领域模块）`,
        );
      }
    }

    // 控制器所属领域：取文件所在目录名（system/user → user，auth → auth）
    let expectedDomainSet = null;
    let mixed = false;
    for (const controllerName of mod.controllers) {
      const controller = controllerByName.get(controllerName);
      if (!controller) continue;
      const dir = path.basename(
        path.dirname(controller.file.replace(/\\/g, "/")),
      );
      const names = [...(domainModules.get(dir) ?? [])].sort();
      if (expectedDomainSet === null) {
        expectedDomainSet = names;
      } else if (expectedDomainSet.join(",") !== names.join(",")) {
        mixed = true;
      }
    }
    if (mixed) {
      issues.push(
        `控制器模块 ${mod.name} 混入了不同领域的控制器：${mod.controllers.join(", ")}`,
      );
    }
    const expected = new Set(expectedDomainSet ?? []);
    const systemImports = mod.imports.filter(
      (name) => allDomainModules.has(name) || aggregate.has(name),
    );
    const missingDomain = [...expected].filter(
      (name) => !systemImports.includes(name),
    );
    const extraImports = systemImports.filter(
      (name) => !expected.has(name) && !aggregate.has(name),
    );
    if (missingDomain.length) {
      issues.push(
        `控制器模块 ${mod.name} 未导入所属领域模块：${missingDomain.join(", ")}`,
      );
    }
    for (const name of extraImports) {
      issues.push(
        `控制器模块 ${mod.name} 导入了非本域模块：${name}（仅允许 ${[...expected].join(", ") || "基础设施模块"}）`,
      );
    }

    const visible = new Set();
    for (const name of mod.providers) visible.add(name);
    for (const name of mod.imports) {
      for (const token of collectExportedTokens(name)) visible.add(token);
    }
    for (const controllerName of mod.controllers) {
      const controller = controllerByName.get(controllerName);
      if (!controller) continue;
      for (const dep of controller.dependencies) {
        if (!visible.has(dep)) {
          issues.push(
            `控制器模块 ${mod.name} 的 ${controller.name} 注入了不可见依赖 ${dep}（只允许本模块 providers 或所导入模块的 exports）`,
          );
        }
      }
    }
  }
  return issues;
}

function run() {
  const root = repoRoot();
  const apiSrc = path.join(root, "apps/admin-api/src");
  const systemSrc = path.join(root, "packages/system-core/src");
  const serverSrc = path.join(root, "packages/server-core/src");

  for (const dir of [apiSrc, systemSrc, serverSrc]) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      console.error(`✖ 预期目录不存在：${path.relative(root, dir)}`);
      return 1;
    }
  }

  const controllers = [];
  for (const file of walk(apiSrc, { skip: SKIP_DIRS })) {
    if (!file.endsWith(".controller.ts")) continue;
    const source = fs.readFileSync(file, "utf8");
    const names = extractControllerClasses(source);
    if (names.size === 0) continue;
    const deps = extractControllerDependencies(source);
    for (const name of names) {
      controllers.push({
        name,
        file: path.relative(root, file).replace(/\\/g, "/"),
        dependencies: deps.get(name) ?? [],
      });
    }
  }

  const modules = [];
  for (const file of walk(apiSrc, { skip: SKIP_DIRS })) {
    if (!file.endsWith(".module.ts")) continue;
    const source = fs.readFileSync(file, "utf8");
    for (const mod of extractModuleDeclarations(source)) {
      modules.push({
        ...mod,
        file: path.relative(root, file).replace(/\\/g, "/"),
      });
    }
  }

  const externalExports = new Map();
  const domainModules = new Map();
  const aggregateModules = new Set();
  for (const base of [systemSrc, serverSrc]) {
    for (const file of walk(base, { skip: SKIP_DIRS })) {
      if (!file.endsWith(".module.ts")) continue;
      const source = fs.readFileSync(file, "utf8");
      for (const mod of extractModuleDeclarations(source)) {
        externalExports.set(mod.name, mod.exports);
        if (base !== systemSrc) continue;
        const segments = path.relative(systemSrc, file).split(path.sep);
        if (segments.length === 1) {
          // system.module.ts：聚合导出全部领域，控制器模块禁止导入
          aggregateModules.add(mod.name);
        } else {
          const dir = segments[0];
          if (!domainModules.has(dir)) domainModules.set(dir, new Set());
          domainModules.get(dir).add(mod.name);
        }
      }
    }
  }

  if (
    controllers.length === 0 ||
    externalExports.size === 0 ||
    aggregateModules.size === 0 ||
    domainModules.size === 0
  ) {
    console.error("✖ 未扫描到预期的控制器/模块声明，门禁拒绝放行");
    return 1;
  }

  const issues = findControllerScopeIssues({
    modules,
    controllers,
    externalExports,
    domainModules,
    aggregateModules,
  });
  if (issues.length) {
    console.error("✖ 控制器注册或模块隔离检查失败：");
    for (const issue of issues) console.error("  -", issue);
    return 1;
  }

  const controllerModuleCount = modules.filter(
    (mod) => mod.controllers.length > 0,
  ).length;
  console.log(
    `✔ 控制器注册与模块隔离一致（${controllers.length} 个控制器，${controllerModuleCount} 个控制器模块）`,
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}
