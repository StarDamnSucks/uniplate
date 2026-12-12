import type { SysDept, SysMenu } from "@/types/models";

export const mockUsers = [
  {
    id: "1",
    username: "admin",
    nickname: "管理员",
    email: "admin@example.com",
    status: 1,
    deptId: "1",
    deptName: "总公司",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    username: "user1",
    nickname: "普通用户",
    email: "user1@example.com",
    status: 1,
    deptId: "2",
    deptName: "技术部",
    createTime: "2026-02-01T00:00:00.000Z",
    updateTime: "2026-02-01T00:00:00.000Z",
  },
  {
    id: "3",
    username: "disabled",
    nickname: "已停用",
    email: "disabled@example.com",
    status: 0,
    deptId: "1",
    deptName: "总公司",
    createTime: "2026-03-01T00:00:00.000Z",
    updateTime: "2026-03-01T00:00:00.000Z",
  },
];

export const mockRoles = [
  {
    id: "1",
    roleName: "超级管理员",
    roleKey: "admin",
    roleSort: 1,
    dataScope: 1,
    status: 1,
    remark: "拥有所有权限",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    roleName: "普通角色",
    roleKey: "user",
    roleSort: 2,
    dataScope: 5,
    status: 1,
    remark: "仅本人数据",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
];

export const mockConfigs = [
  {
    id: "1",
    configName: "站点名称",
    configKey: "site.name",
    configValue: "Uniplate Admin",
    isAllowChange: true,
    remark: "系统站点名称",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    configName: "站点版权",
    configKey: "site.copyright",
    configValue: "© 2026",
    isAllowChange: false,
    remark: "",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
];

export const mockNotices = [
  {
    id: "1",
    noticeTitle: "系统升级通知",
    noticeType: 1,
    noticeContent: "系统将于今晚进行升级维护。",
    status: 1,
    remark: "",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    noticeTitle: "春节放假安排",
    noticeType: 2,
    noticeContent: "春节放假时间为...",
    status: 0,
    remark: "已关闭",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
];

export const mockDepts: SysDept[] = [
  {
    id: "1",
    deptName: "总公司",
    parentId: "0",
    ancestors: "0",
    orderNum: 1,
    leader: "张总",
    phone: "13800000001",
    email: "zhang@example.com",
    status: 1,
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
    children: [
      {
        id: "2",
        deptName: "技术部",
        parentId: "1",
        ancestors: "0,1",
        orderNum: 1,
        leader: "李总",
        status: 1,
        createTime: "2026-01-01T00:00:00.000Z",
        updateTime: "2026-01-01T00:00:00.000Z",
        children: [],
      },
    ],
  },
];

export const mockMenus: SysMenu[] = [
  {
    menuId: "1",
    menuName: "系统管理",
    menuType: 0,
    parentId: "0",
    orderNum: 1,
    path: "/system",
    permission: "",
    status: 1,
    metaInfo: '{"icon":"ep:setting"}',
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
    children: [
      {
        menuId: "2",
        menuName: "用户管理",
        menuType: 1,
        parentId: "1",
        orderNum: 1,
        path: "/dashboard/users",
        permission: "system:user:list",
        status: 1,
        metaInfo: '{"icon":"ep:user"}',
        createTime: "2026-01-01T00:00:00.000Z",
        updateTime: "2026-01-01T00:00:00.000Z",
        children: [],
      },
    ],
  },
];

export const mockCurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  email: "admin@example.com",
  roles: ["admin"],
  permissions: ["*:*:*"],
};

export const mockAccessToken = "mock-access-token-12345";

export const mockOperationLogs = [
  {
    operationId: "1",
    requestModule: "用户管理",
    businessType: 1,
    calledMethod: "com.uniplate.admin.controller.UserController.list",
    requestMethod: "GET",
    operatorType: 1,
    username: "admin",
    deptName: "总公司",
    requestUrl: "/api/sys-users",
    operatorIp: "127.0.0.1",
    operatorLocation: "内网本地",
    operationParam: "",
    operationResult: "success",
    status: 1,
    errorStack: null,
    operationTime: "2026-07-01T10:00:00.000Z",
    costTime: 45,
  },
  {
    operationId: "2",
    requestModule: "角色管理",
    businessType: 2,
    calledMethod: "com.uniplate.admin.controller.RoleController.create",
    requestMethod: "POST",
    operatorType: 1,
    username: "admin",
    deptName: "总公司",
    requestUrl: "/api/sys-roles",
    operatorIp: "127.0.0.1",
    operatorLocation: "内网本地",
    operationParam: '{"roleName":"test"}',
    operationResult: "success",
    status: 0,
    errorStack: "权限不足",
    operationTime: "2026-07-02T14:30:00.000Z",
    costTime: 120,
  },
];

export const mockLoginLogs = [
  {
    infoId: "1",
    username: "admin",
    ipAddress: "192.168.1.1",
    loginLocation: "内网本地",
    browser: "Chrome 120",
    operationSystem: "Windows 10",
    status: 1,
    msg: "登录成功",
    loginTime: "2026-07-01T09:00:00.000Z",
  },
  {
    infoId: "2",
    username: "user1",
    ipAddress: "10.0.0.1",
    loginLocation: "内网本地",
    browser: "Firefox 121",
    operationSystem: "macOS 14",
    status: 0,
    msg: "密码错误",
    loginTime: "2026-07-01T09:05:00.000Z",
  },
];
