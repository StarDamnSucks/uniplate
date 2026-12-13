/**
 * @file 系统表单 payload 与校验测试
 */
import { describe, expect, it } from "vitest";
import {
  buildDeptPayload,
  deptFormSchema,
} from "../depts/_components/dept-form-payload";
import {
  buildMenuPayload,
  menuFormSchema,
} from "../menus/_components/menu-form-payload";
import {
  buildRolePayload,
  roleFormSchema,
} from "../roles/_components/role-form-payload";

describe("表单清空语义", () => {
  it("部门编辑清空负责人/电话/邮箱应发送 null", () => {
    expect(
      buildDeptPayload({
        deptName: "研发",
        parentId: "0",
        orderNum: "10",
        leader: "",
        phone: "",
        email: "",
        status: "1",
      }),
    ).toMatchObject({ leader: null, phone: null, email: null, orderNum: 10 });
  });

  it("菜单编辑清空图标/路径/权限应发送空 metaInfo 与 null", () => {
    expect(
      buildMenuPayload({
        menuName: "菜单",
        menuType: "1",
        parentId: "0",
        routerName: "",
        path: "",
        permission: "",
        icon: "",
        orderNum: "2",
        status: "1",
        remark: "",
      }),
    ).toMatchObject({
      routerName: "",
      path: null,
      permission: null,
      remark: null,
      metaInfo: "{}",
    });
  });

  it("菜单编辑应保留 metaInfo 中 icon 以外的扩展键", () => {
    const payload = buildMenuPayload(
      {
        menuName: "菜单",
        menuType: "1",
        parentId: "0",
        routerName: "",
        path: "/demo",
        permission: "",
        icon: "new-icon",
        orderNum: "2",
        status: "1",
        remark: "",
      },
      {
        baseMetaInfo: JSON.stringify({
          hidden: true,
          cache: false,
          icon: "old",
        }),
      },
    );
    expect(JSON.parse(payload.metaInfo)).toEqual({
      hidden: true,
      cache: false,
      icon: "new-icon",
    });
  });

  it("角色编辑清空备注应发送 null", () => {
    expect(
      buildRolePayload(
        {
          roleName: "角色",
          roleKey: "role",
          roleSort: "1",
          dataScope: "1",
          status: "1",
          remark: "",
        },
        {
          isSystemRole: false,
        },
      ),
    ).toMatchObject({ remark: null, roleSort: 1, dataScope: 1 });
  });
});

describe("表单校验", () => {
  it("部门电话接受历史座机号（仅限制长度）", () => {
    expect(
      deptFormSchema.safeParse({
        deptName: "研发",
        parentId: "0",
        orderNum: "1",
        leader: "",
        phone: "010-88888888",
        email: "",
        status: "1",
      }).success,
    ).toBe(true);
  });

  it("菜单权限标识格式非法应失败", () => {
    expect(
      menuFormSchema.safeParse({
        menuName: "菜单",
        menuType: "1",
        parentId: "0",
        routerName: "",
        path: "",
        permission: "system:user",
        icon: "",
        orderNum: "1",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });

  it("菜单图标超过合理长度应在前端拦截（避免 metaInfo 超限报错定位不到字段）", () => {
    expect(
      menuFormSchema.safeParse({
        menuName: "菜单",
        menuType: "1",
        parentId: "0",
        routerName: "",
        path: "",
        permission: "",
        icon: "i".repeat(65),
        orderNum: "1",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });

  it("部门排序号非整数应失败", () => {
    expect(
      deptFormSchema.safeParse({
        deptName: "研发",
        parentId: "0",
        orderNum: "abc",
        leader: "",
        phone: "",
        email: "",
        status: "1",
      }).success,
    ).toBe(false);
  });

  it("菜单权限标识超过 128 字符应失败", () => {
    expect(
      menuFormSchema.safeParse({
        menuName: "菜单",
        menuType: "1",
        parentId: "0",
        routerName: "",
        path: "",
        permission: "a".repeat(129),
        icon: "",
        orderNum: "1",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });

  it("角色数据权限超出 1-5 应失败", () => {
    expect(
      roleFormSchema.safeParse({
        roleName: "角色",
        roleKey: "role",
        roleSort: "1",
        dataScope: "9",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });

  it("角色标识格式非法应失败", () => {
    expect(
      roleFormSchema.safeParse({
        roleName: "角色",
        roleKey: "1-invalid key",
        roleSort: "1",
        dataScope: "1",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });

  it("角色排序值超出数据库 Int 上限应失败", () => {
    expect(
      roleFormSchema.safeParse({
        roleName: "角色",
        roleKey: "role",
        roleSort: "2147483648",
        dataScope: "1",
        status: "1",
        remark: "",
      }).success,
    ).toBe(false);
  });
});
