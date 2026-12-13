/**
 * @file 关联表属主门禁单测
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  findOwnershipViolations,
  RELATION_OWNERS,
} from "../check-relation-ownership.mjs";

const USER_ROLE_OWNER = RELATION_OWNERS.sysUserRole;
const ROLE_GRANT_OWNER = RELATION_OWNERS.sysRoleMenu;

test("属主文件内的写入不报错", () => {
  const violations = findOwnershipViolations([
    {
      file: USER_ROLE_OWNER,
      source: "await tx.sysUserRole.deleteMany({ where: { userId } });",
    },
    {
      file: ROLE_GRANT_OWNER,
      source:
        "await tx.sysRoleDept.deleteMany({});\nawait tx.sysRoleMenu.createMany({});",
    },
  ]);
  assert.deepEqual(violations, []);
});

test("其他域写关联表会报出文件与行号", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: [
        "async remove() {",
        "  await lockDeptTree(tx);",
        "  await tx.sysRoleDept.deleteMany({ where: { deptId } });",
        "}",
      ].join("\n"),
    },
  ]);

  assert.equal(violations.length, 1);
  assert.equal(violations[0].model, "sysRoleDept");
  assert.equal(violations[0].method, "deleteMany");
  assert.equal(violations[0].line, 3);
  assert.equal(violations[0].owner, ROLE_GRANT_OWNER);
});

test("注释中的写入示例不算违规", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: [
        "// 历史实现：await tx.sysRoleDept.deleteMany({});",
        "/* tx.sysUserRole.createMany({ data }); */",
      ].join("\n"),
    },
  ]);
  assert.deepEqual(violations, []);
});

test("原生 SQL 写关联表也会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/user/sys-user.service.ts",
      source: "await prisma.$executeRaw`DELETE FROM sys_user_role WHERE 1=1`;",
    },
  ]);

  assert.equal(violations.length, 1);
  assert.equal(violations[0].model, "sys_user_role (raw SQL)");
});

test("读操作与相似前缀不受影响", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/menu/sys-menu.service.ts",
      source: [
        "await this.prisma.sysRoleMenu.count({ where: { menuId } });",
        "await this.prisma.sysUserRole.findMany({});",
        "await this.prisma.sysUserRoleAudit.create({});",
      ].join("\n"),
    },
  ]);
  assert.deepEqual(violations, []);
});

test("方括号访问、可选链与 *AndReturn 写方法都会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: [
        'await tx["sysRoleDept"].deleteMany({});',
        "await tx.sysRoleDept?.deleteMany({});",
        "await tx.sysUserRole.createManyAndReturn({ data: [] });",
      ].join("\n"),
    },
  ]);

  assert.equal(violations.length, 3);
  assert.deepEqual(violations.map((item) => item.method).sort(), [
    "createManyAndReturn",
    "deleteMany",
    "deleteMany",
  ]);
});

test("解构 delegate 视为逃逸", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: "const { sysRoleDept: rd } = tx;\nawait rd.deleteMany({});",
    },
  ]);

  assert.equal(violations.length, 1);
  assert.equal(violations[0].method, "destructure");
  assert.equal(violations[0].model, "sysRoleDept");
});

test("带引号、schema、ONLY 与 TRUNCATE 的原生 SQL 都会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/user/sys-user.service.ts",
      source: [
        'await prisma.$executeRawUnsafe(`DELETE FROM "sys_user_role"`);',
        "await prisma.$executeRawUnsafe(`DELETE FROM public.sys_user_role`);",
        "await prisma.$executeRawUnsafe(`DELETE FROM ONLY sys_user_role`);",
        "await prisma.$executeRawUnsafe(`TRUNCATE TABLE public.sys_role_dept`);",
      ].join("\n"),
    },
  ]);

  assert.equal(violations.length, 4);
  assert.ok(
    violations.every((item) => item.model.endsWith("(raw SQL)")),
  );
});

test("多行/带类型注解/参数解构都会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: [
        "const {",
        "  sysRoleDept: rd,",
        "} = tx;",
        "const { sysUserRole: ur }: any = tx;",
        "function wipe({ sysRoleMenu: rm }) {",
        "  return rm;",
        "}",
      ].join("\n"),
    },
  ]);

  assert.equal(
    violations.filter((item) => item.method === "destructure").length,
    3,
  );
});

test("delegate 传参、模板方括号与方法名方括号都会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/dept/sys-dept.service.ts",
      source: [
        "await wipe(tx.sysRoleDept);",
        "await tx[`sysUserRole`].deleteMany({});",
        'await tx.sysRoleMenu["deleteMany"]({});',
      ].join("\n"),
    },
  ]);

  const methods = violations.map((item) => item.method).sort();
  assert.deepEqual(methods, [
    "delegate-escape",
    "deleteMany",
    "deleteMany",
  ]);
});

test("COPY 原生导入也会被拦截", () => {
  const violations = findOwnershipViolations([
    {
      file: "packages/system-core/src/menu/sys-menu.service.ts",
      source:
        "await prisma.$executeRawUnsafe(`COPY sys_role_menu FROM STDIN`);",
    },
  ]);

  assert.equal(violations.length, 1);
  assert.equal(violations[0].method, "COPY");
});
