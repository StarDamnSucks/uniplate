/**
 * @file 控制器注册门禁单测
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  extractControllerClasses,
  findRegistrationIssues,
} from "../check-controller-registration.mjs";

test("提取 @Controller 类名，长 JSDoc 也能命中", () => {
  const source = `/** ${"x".repeat(700)} */\n@Controller("x")\nexport class XController {}`;
  assert.deepEqual([...extractControllerClasses(source)], ["XController"]);
});

test("装饰器链超过 600 字符也能命中类名", () => {
  const source = `@Controller("x")\n${"@UseGuards(SomeGuard)\n".repeat(80)}export class XController {}`;
  assert.deepEqual([...extractControllerClasses(source)], ["XController"]);
});

test("非导出控制器 + export {} 也能识别", () => {
  const source = `@Controller("hidden")\nclass HiddenController {}\nexport { HiddenController };`;
  assert.deepEqual([...extractControllerClasses(source)], ["HiddenController"]);
});

test("不会把后续 DTO 当成控制器", () => {
  const source = `@Controller("hidden")\nclass HiddenController {}\nexport class SomeDto {}`;
  assert.deepEqual([...extractControllerClasses(source)], ["HiddenController"]);
});

test("未注册、悬空与重复注册控制器都要报", () => {
  const issues = findRegistrationIssues(
    new Set(["A", "B"]),
    ["A", "CController", "A"],
  );
  assert.deepEqual(issues.missing, ["B"]);
  assert.deepEqual(issues.dangling, ["CController"]);
  assert.deepEqual(issues.duplicates, ["A"]);
});

test("悬空判定不依赖 Controller 后缀", () => {
  const issues = findRegistrationIssues(new Set(["A"]), ["A", "Renamed"]);
  assert.deepEqual(issues.dangling, ["Renamed"]);
});

test("按 AST 提取 @Module 的 imports/controllers/providers/exports", async () => {
  const { extractModuleDeclarations } = await import(
    "../check-controller-registration.mjs"
  );
  const source = `
    @Module({
      imports: [ServerCoreModule, SysUserModule],
      controllers: [SysUserController],
      providers: [LocalService, { provide: TOKEN, useClass: Impl }],
      exports: [SysUserService],
    })
    export class SysUserControllerModule {}
    export class NotAModule {}
  `;
  const modules = extractModuleDeclarations(source);
  assert.equal(modules.length, 1);
  assert.equal(modules[0].name, "SysUserControllerModule");
  assert.deepEqual([...modules[0].imports], [
    "ServerCoreModule",
    "SysUserModule",
  ]);
  assert.deepEqual([...modules[0].controllers], ["SysUserController"]);
  assert.deepEqual([...modules[0].providers], ["LocalService", "TOKEN", "Impl"]);
  assert.deepEqual([...modules[0].exports], ["SysUserService"]);
});

test("提取控制器构造函数注入的依赖类型", async () => {
  const { extractControllerDependencies } = await import(
    "../check-controller-registration.mjs"
  );
  const source = `
    @Controller("x")
    export class XController {
      constructor(
        private readonly a: SysUserService,
        private readonly b: OtherService,
      ) {}
    }
    @Controller("y")
    export class YController {}
  `;
  const deps = extractControllerDependencies(source);
  assert.deepEqual(deps.get("XController"), ["SysUserService", "OtherService"]);
  assert.deepEqual(deps.get("YController"), []);
});

/**
 * 构造最小 scope 分析输入：user 域控制器模块导入 SysUserModule。
 */
function scopeFixture(overrides = {}) {
  const externalExports = new Map([
    ["SysUserModule", new Set(["SysUserService"])],
    ["SysRoleModule", new Set(["SysRoleService"])],
    ["SystemModule", new Set(["SysUserModule", "SysRoleModule"])],
    ["ServerCoreModule", new Set(["PrismaModule", "RedisModule"])],
    ["PrismaModule", new Set(["PrismaService"])],
    ["RedisModule", new Set(["RedisService"])],
  ]);
  return {
    controllers: [
      {
        name: "SysUserController",
        file: "apps/admin-api/src/system/user/sys-user.controller.ts",
        dependencies: ["SysUserService"],
      },
    ],
    modules: [
      {
        name: "SysUserControllerModule",
        file: "apps/admin-api/src/system/user/sys-user.controller.module.ts",
        imports: ["SysUserModule"],
        controllers: ["SysUserController"],
        providers: [],
        exports: [],
      },
    ],
    externalExports,
    domainModules: new Map([
      ["user", new Set(["SysUserModule"])],
      ["role", new Set(["SysRoleModule"])],
      ["health", new Set(["SysHealthModule"])],
    ]),
    aggregateModules: new Set(["SystemModule"]),
    ...overrides,
  };
}

test("本域控制器模块只导入本域模块并通过", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  assert.deepEqual(findControllerScopeIssues(scopeFixture()), []);
});

test("控制器模块导入聚合 SystemModule 必须报错", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  const fixture = scopeFixture();
  fixture.modules[0].imports = ["SystemModule"];
  const issues = findControllerScopeIssues(fixture);
  assert.ok(issues.some((issue) => issue.includes("SystemModule")));
  assert.ok(issues.some((issue) => issue.includes("SysUserModule")));
});

test("控制器模块导入其他领域模块必须报错", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  const fixture = scopeFixture();
  fixture.modules[0].imports = ["SysUserModule", "SysRoleModule"];
  const issues = findControllerScopeIssues(fixture);
  assert.ok(issues.some((issue) => issue.includes("SysRoleModule")));
  assert.equal(issues.length, 1);
});

test("控制器注入非本域导出的 Service 必须报错", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  const fixture = scopeFixture();
  fixture.controllers[0].dependencies = ["SysUserService", "SysRoleService"];
  const issues = findControllerScopeIssues(fixture);
  assert.equal(issues.length, 1);
  assert.ok(issues[0].includes("SysRoleService"));
});

test("控制器模块允许导入 ServerCoreModule 且展开其导出", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  const fixture = scopeFixture({
    controllers: [
      {
        name: "HealthController",
        file: "apps/admin-api/src/health.controller.ts",
        dependencies: ["HealthService", "RedisService"],
      },
    ],
    modules: [
      {
        name: "HealthModule",
        file: "apps/admin-api/src/health.module.ts",
        imports: ["ServerCoreModule"],
        controllers: ["HealthController"],
        providers: ["HealthService"],
        exports: [],
      },
    ],
  });
  assert.deepEqual(findControllerScopeIssues(fixture), []);
});

test("控制器未注册或重复注册也要报错", async () => {
  const { findControllerScopeIssues } = await import(
    "../check-controller-registration.mjs"
  );
  const missing = scopeFixture();
  missing.controllers.push({
    name: "OrphanController",
    file: "apps/admin-api/src/system/user/orphan.controller.ts",
    dependencies: [],
  });
  assert.ok(
    findControllerScopeIssues(missing).some((issue) =>
      issue.includes("OrphanController"),
    ),
  );

  const duplicate = scopeFixture();
  duplicate.modules.push({ ...duplicate.modules[0] });
  assert.ok(
    findControllerScopeIssues(duplicate).some((issue) =>
      issue.includes("重复注册"),
    ),
  );
});
