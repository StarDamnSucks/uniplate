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
