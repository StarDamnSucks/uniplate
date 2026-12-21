/**
 * @file 前端权限码单一来源
 *
 * 后端 `@RequirePermissions` 仍是权限码的最终真源；前端只在此登记
 * 当前页面/按钮使用到的码，所有路由、工作台、表格列与 PermissionGate
 * 必须引用本文件，禁止再写字符串字面量。
 */

/** 前端已使用的权限码表 */
export const PERMISSIONS = {
  systemUserList: "system:user:list",
  systemUserAdd: "system:user:add",
  systemUserEdit: "system:user:edit",
  systemUserRemove: "system:user:remove",
  systemUserReset: "system:user:reset",

  systemRoleList: "system:role:list",
  systemRoleAdd: "system:role:add",
  systemRoleEdit: "system:role:edit",
  systemRoleRemove: "system:role:remove",
  systemRoleGrant: "system:role:grant",

  systemMenuList: "system:menu:list",
  systemMenuAdd: "system:menu:add",
  systemMenuEdit: "system:menu:edit",
  systemMenuRemove: "system:menu:remove",

  systemDeptList: "system:dept:list",
  systemDeptAdd: "system:dept:add",
  systemDeptEdit: "system:dept:edit",
  systemDeptRemove: "system:dept:remove",

  systemFlagList: "system:flag:list",
  systemFlagAdd: "system:flag:add",
  systemFlagEdit: "system:flag:edit",
  systemFlagRemove: "system:flag:remove",

  monitorOperlogList: "monitor:operlog:list",
  monitorOperlogRemove: "monitor:operlog:remove",
  monitorLogininforList: "monitor:logininfor:list",
  monitorLogininforRemove: "monitor:logininfor:remove",
} as const;

/**
 * 页面级权限码（按路由路径）
 *
 * 路由守卫必须引用这里的值；测试会校验每个路径都有对应页面，
 * 且 `routes.tsx` 使用的权限码与本表一致。
 */
export const PAGE_PERMISSIONS = {
  "/system/users": PERMISSIONS.systemUserList,
  "/system/roles": PERMISSIONS.systemRoleList,
  "/system/menus": PERMISSIONS.systemMenuList,
  "/system/depts": PERMISSIONS.systemDeptList,
  "/system/feature-flags": PERMISSIONS.systemFlagList,
  "/system/logs/operation": PERMISSIONS.monitorOperlogList,
  "/system/logs/login": PERMISSIONS.monitorLogininforList,
} as const;
