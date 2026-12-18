/**
 * @file 领域模块注册门禁单测
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  findInfrastructureAggregationIssues,
  findMissingInfraImports,
  findModuleIssues,
  hasGlobalDecorator,
  readArrayFromSource,
} from "../check-system-modules.mjs";

test("注释掉的 imports 条目不算已注册", () => {
  const source = "imports: [\n  A,\n  // B,\n  C,\n]";
  assert.deepEqual([...readArrayFromSource(source, "imports")], ["A", "C"]);
});

test("嵌套数组不会截断", () => {
  const source = "imports: [A, ConfigModule.forRoot({ load: [x] }), B]";
  assert.deepEqual([...readArrayFromSource(source, "imports")], [
    "A",
    "ConfigModule",
    "B",
  ]);
});

test("缺 imports/exports/dangling 都报", () => {
  const issues = findModuleIssues(
    new Set(["A", "B"]),
    new Set(["A"]),
    new Set(["A"]),
    new Set(["B"]),
  );
  assert.deepEqual(issues.missingImports, ["B"]);
  assert.deepEqual(issues.missingExports, ["B"]);
  assert.deepEqual(issues.dangling, []);
});

test("字符串里的方括号/imports 不干扰数组解析", () => {
  const source = `imports: [A, "] , B", C]`;
  assert.deepEqual([...readArrayFromSource(source, "imports")], ["A", "C"]);
  const withStringArray = `const s = "imports: [Fake]";\n@Module({ imports: [A], exports: [A] })`;
  assert.deepEqual([...readArrayFromSource(withStringArray, "imports")], ["A"]);
});

test("悬空模块引用要报", () => {
  const issues = findModuleIssues(
    new Set(["A"]),
    new Set(["A", "B"]),
    new Set(["A"]),
    new Set(["B"]),
  );
  assert.deepEqual(issues.dangling, ["B"]);
});

test("@Global() 装饰器要识别，注释里的不算", () => {
  assert.equal(hasGlobalDecorator("@Global()\n@Module({})"), true);
  assert.equal(hasGlobalDecorator("@Global ( )\n@Module({})"), true);
  assert.equal(hasGlobalDecorator("// @Global()\n@Module({})"), false);
  assert.equal(hasGlobalDecorator("@Module({})"), false);
});

test("领域模块必须显式导入 ServerCoreModule", () => {
  const missing = findMissingInfraImports([
    { name: "GoodModule", imports: new Set(["ServerCoreModule"]) },
    { name: "BadModule", imports: new Set(["RbacModule"]) },
    { name: "NoImportsModule", imports: null },
  ]);
  assert.deepEqual(missing, ["BadModule", "NoImportsModule"]);
});

test("ServerCoreModule 必须导入并导出 PrismaModule / RedisModule", () => {
  assert.deepEqual(
    findInfrastructureAggregationIssues(
      new Set(["PrismaModule", "RedisModule"]),
      new Set(["PrismaModule", "RedisModule"]),
    ),
    [],
  );
  assert.deepEqual(
    findInfrastructureAggregationIssues(new Set(["PrismaModule"]), null),
    ["PrismaModule", "RedisModule"],
  );
  assert.deepEqual(
    findInfrastructureAggregationIssues(
      new Set(["PrismaModule", "RedisModule"]),
      new Set(["PrismaModule"]),
    ),
    ["RedisModule"],
  );
});
