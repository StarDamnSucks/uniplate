/**
 * @file transform 契约覆盖测试
 *
 * fixture 使用 `satisfies XxxResponse`：响应新增必填字段时这里会编译失败。
 * 每个模型再断言契约映射字段确实出现在转换结果中。
 */
import { describe, expect, it } from "vitest";

import { itemAt } from "@test/array";
import type {
  DeptOptionDto,
  DeptResponse,
  LoginLogResponse,
  MenuResponse,
  OperationLogResponse,
  RoleResponse,
  UserDetailResponse,
  UserListItemResponse,
} from "@/types/api";
import {
  DEPT_CONTRACT_MAP,
  DEPT_OPTION_CONTRACT_MAP,
  LOGIN_LOG_CONTRACT_MAP,
  MENU_CONTRACT_MAP,
  OPERATION_LOG_CONTRACT_MAP,
  ROLE_CONTRACT_MAP,
  USER_CONTRACT_MAP,
} from "@/types/models";

import {
  transformDept,
  transformDeptOptionTree,
  transformDeptTree,
  transformLoginLog,
  transformMenuTree,
  transformMenu,
  transformOperationLog,
  transformRole,
  transformUser,
} from "../transform/index";

const userFixture = {
  userId: "9007199254740993",
  username: "admin",
  nickname: "管理员",
  email: "admin@example.com",
  phoneNumber: "13800000000",
  avatar: "/avatar.png",
  status: 1,
  isAdmin: true,
  deptId: "10",
  loginIp: "127.0.0.1",
  loginDate: "2026-11-01T00:00:00.000Z",
  createTime: "2026-01-01T00:00:00.000Z",
  updateTime: "2026-02-01T00:00:00.000Z",
  deptName: "研发部",
  roleIds: ["1"],
  roles: [{ roleId: "1", roleName: "管理员" }],
} satisfies UserListItemResponse;

const userDetailFixture = {
  userId: "2",
  username: "detail",
  nickname: "详情用户",
  email: null,
  phoneNumber: null,
  avatar: null,
  status: 1,
  isAdmin: false,
  deptId: null,
  dept: { deptName: "详情部" },
  loginIp: null,
  loginDate: null,
  createTime: "2026-01-01T00:00:00.000Z",
  updateTime: "2026-02-01T00:00:00.000Z",
} satisfies UserDetailResponse;

const roleFixture = {
  roleId: "1",
  roleName: "管理员",
  roleKey: "admin",
  roleSort: 1,
  dataScope: 1,
  status: 1,
  isSystem: true,
  remark: "内置角色",
  creatorId: "0",
  createTime: "2026-01-01T00:00:00.000Z",
  updaterId: "0",
  updateTime: "2026-02-01T00:00:00.000Z",
  deletedAt: "2026-03-01T00:00:00.000Z",
} satisfies RoleResponse;

const menuFixture = {
  menuId: "1",
  menuName: "用户管理",
  menuType: 1,
  orderNum: 1,
  routerName: "Users",
  parentId: "0",
  path: "/system/users",
  permission: "system:user:list",
  metaInfo: '{"icon":"users"}',
  status: 1,
  remark: "",
  creatorId: "0",
  createTime: "2026-01-01T00:00:00.000Z",
  updaterId: "0",
  updateTime: "2026-02-01T00:00:00.000Z",
  deletedAt: "2026-03-01T00:00:00.000Z",
  children: [],
} satisfies MenuResponse;

const deptFixture = {
  deptId: "2",
  parentId: "0",
  ancestors: "0",
  deptName: "研发部",
  orderNum: 1,
  leaderName: "张三",
  phone: "13800000000",
  email: "rd@example.com",
  status: 1,
  creatorId: "0",
  createTime: "2026-01-01T00:00:00.000Z",
  updaterId: "0",
  updateTime: "2026-02-01T00:00:00.000Z",
  deletedAt: "2026-03-01T00:00:00.000Z",
  children: [],
} satisfies DeptResponse;

const deptOptionFixture = {
  deptId: "2",
  deptName: "研发部",
  parentId: "0",
  children: [{ deptId: "3", deptName: "前端组", parentId: "2" }],
} satisfies DeptOptionDto;

const operationLogFixture = {
  operationId: "9",
  businessType: 2,
  requestMethod: 1,
  requestModule: "用户管理",
  requestUrl: "/sys-users",
  calledMethod: "SysUserController.update",
  operatorType: 1,
  userId: "1",
  username: "admin",
  operatorIp: "127.0.0.1",
  operatorLocation: "内网",
  deptId: "10",
  deptName: "研发部",
  status: 1,
  costTime: 12,
  operationTime: "2026-11-01T00:00:00.000Z",
  operationParam: '{"id":"1"}',
  operationResult: '{"code":0}',
  errorStack: "stack",
} satisfies OperationLogResponse;

const loginLogFixture = {
  infoId: "3",
  username: "admin",
  ipAddress: "127.0.0.1",
  loginLocation: "内网",
  browser: "Chrome",
  operationSystem: "macOS",
  status: 1,
  msg: "登录成功",
  loginTime: "2026-11-01T00:00:00.000Z",
} satisfies LoginLogResponse;

/** 记录 transform 实际读取的字段 */
function trackReads<T extends object>(fixture: T) {
  const read = new Set<string>();
  const proxy = new Proxy(fixture, {
    get(target, property, receiver) {
      if (typeof property === "string") read.add(property);
      return Reflect.get(target, property, receiver);
    },
    has(target, property) {
      if (typeof property === "string") read.add(property);
      return Reflect.has(target, property);
    },
  });
  return { fixture: proxy as T, read };
}

describe("transform 契约覆盖", () => {
  it("用户：契约映射字段全部出现在结果中", () => {
    const result = transformUser(userFixture);
    expect(result).toMatchObject({
      id: "9007199254740993",
      deptName: "研发部",
      loginIp: "127.0.0.1",
      loginDate: "2026-11-01T00:00:00.000Z",
      roleIds: ["1"],
      roles: [{ roleId: "1", roleName: "管理员" }],
    });
    for (const key of Object.values(USER_CONTRACT_MAP)) {
      expect(result).toHaveProperty(key);
    }
  });

  it("用户详情响应：dept.deptName 回退并读取全部契约字段", () => {
    const { fixture, read } = trackReads(userDetailFixture);
    const result = transformUser(fixture);
    expect(result.deptName).toBe("详情部");
    expect(result.roleIds).toEqual([]);
    expect(result.roles).toEqual([]);
    for (const key of Object.keys(USER_CONTRACT_MAP)) {
      expect(read.has(key), `transformUser 未读取 ${key}`).toBe(true);
    }
  });

  it("列表 deptName 为空时应回退到 dept.deptName", () => {
    const result = transformUser({
      ...userFixture,
      deptName: null,
      dept: { deptName: "回退部" },
    });
    expect(result.deptName).toBe("回退部");
  });

  it("角色：契约映射字段全部出现在结果中", () => {
    const result = transformRole(roleFixture);
    expect(result).toMatchObject({
      id: "1",
      creatorId: "0",
      updaterId: "0",
      deletedAt: "2026-03-01T00:00:00.000Z",
    });
    for (const key of Object.values(ROLE_CONTRACT_MAP)) {
      expect(result).toHaveProperty(key);
    }
    const { fixture, read } = trackReads(roleFixture);
    transformRole(fixture);
    for (const key of Object.keys(ROLE_CONTRACT_MAP)) {
      expect(read.has(key), `transformRole 未读取 ${key}`).toBe(true);
    }
  });

  it("菜单：契约映射字段全部出现在结果中", () => {
    const result = transformMenu(menuFixture);
    expect(result).toMatchObject({
      menuId: "1",
      metaInfo: '{"icon":"users"}',
      creatorId: "0",
      updaterId: "0",
      deletedAt: "2026-03-01T00:00:00.000Z",
    });
    for (const key of Object.values(MENU_CONTRACT_MAP)) {
      if (key === "children") continue;
      expect(result).toHaveProperty(key);
    }
    const { fixture, read } = trackReads(menuFixture);
    transformMenu(fixture);
    for (const key of Object.keys(MENU_CONTRACT_MAP)) {
      if (key === "children") continue;
      expect(read.has(key), `transformMenu 未读取 ${key}`).toBe(true);
    }
  });

  it("菜单树：children 递归映射完整", () => {
    const parent = itemAt(
      transformMenuTree([
        {
          ...menuFixture,
          children: [
            {
              ...menuFixture,
              menuId: "2",
              menuName: "子菜单",
              parentId: "1",
            },
          ],
        },
      ]),
      0,
    );
    expect(parent.children?.[0]).toMatchObject({
      menuId: "2",
      menuName: "子菜单",
      parentId: "1",
      metaInfo: '{"icon":"users"}',
    });
  });

  it("部门：契约映射字段全部出现在结果中", () => {
    const result = transformDept(deptFixture);
    expect(result).toMatchObject({
      id: "2",
      ancestors: "0",
      leader: "张三",
      creatorId: "0",
      updaterId: "0",
      deletedAt: "2026-03-01T00:00:00.000Z",
    });
    for (const key of Object.values(DEPT_CONTRACT_MAP)) {
      if (key === "children") continue;
      expect(result).toHaveProperty(key);
    }
    const { fixture, read } = trackReads(deptFixture);
    transformDept(fixture);
    for (const key of Object.keys(DEPT_CONTRACT_MAP)) {
      if (key === "children") continue;
      expect(read.has(key), `transformDept 未读取 ${key}`).toBe(true);
    }
  });

  it("部门树：children 递归映射完整", () => {
    const parent = itemAt(
      transformDeptTree([
        {
          ...deptFixture,
          children: [
            {
              ...deptFixture,
              deptId: "3",
              deptName: "前端组",
              parentId: "2",
              ancestors: "0,2",
            },
          ],
        },
      ]),
      0,
    );
    expect(parent.children?.[0]).toMatchObject({
      id: "3",
      deptName: "前端组",
      parentId: "2",
      ancestors: "0,2",
    });
  });

  it("部门下拉选项：三字段契约与 children 递归", () => {
    const root = itemAt(transformDeptOptionTree([deptOptionFixture]), 0);
    expect(root).toMatchObject({
      id: "2",
      deptName: "研发部",
      parentId: "0",
    });
    expect(root.children?.[0]).toMatchObject({
      id: "3",
      deptName: "前端组",
      parentId: "2",
    });
    expect(Object.keys(DEPT_OPTION_CONTRACT_MAP).sort()).toEqual([
      "children",
      "deptId",
      "deptName",
      "parentId",
    ]);
  });

  it("操作日志：详情字段完整映射", () => {
    const result = transformOperationLog(operationLogFixture);
    expect(result).toMatchObject({
      id: "9",
      title: "用户管理",
      method: "SysUserController.update",
      requestMethod: "POST",
      userId: "1",
      operName: "admin",
      deptId: "10",
      deptName: "研发部",
      operParam: '{"id":"1"}',
      jsonResult: '{"code":0}',
      errorMsg: "stack",
    });
    for (const key of Object.values(OPERATION_LOG_CONTRACT_MAP)) {
      expect(result).toHaveProperty(key);
    }
    const { fixture, read } = trackReads(operationLogFixture);
    transformOperationLog(fixture);
    for (const key of Object.keys(OPERATION_LOG_CONTRACT_MAP)) {
      expect(read.has(key), `transformOperationLog 未读取 ${key}`).toBe(true);
    }
  });

  it("登录日志：契约映射字段全部出现在结果中", () => {
    const result = transformLoginLog(loginLogFixture);
    expect(result).toMatchObject({
      id: "3",
      ipaddr: "127.0.0.1",
      os: "macOS",
      loginTime: "2026-11-01T00:00:00.000Z",
    });
    for (const key of Object.values(LOGIN_LOG_CONTRACT_MAP)) {
      expect(result).toHaveProperty(key);
    }
    const { fixture, read } = trackReads(loginLogFixture);
    transformLoginLog(fixture);
    for (const key of Object.keys(LOGIN_LOG_CONTRACT_MAP)) {
      expect(read.has(key), `transformLoginLog 未读取 ${key}`).toBe(true);
    }
  });
});
