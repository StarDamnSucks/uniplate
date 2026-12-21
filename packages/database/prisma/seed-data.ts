/**
 * @file seed 基准数据
 *
 * 菜单、按钮与下线清单；不含运行时逻辑。弱口令表统一由
 * `@uniplate/contracts` 提供，避免 seed 与运行时策略漂移。
 */
export const MENUS = [
  // ===== 系统管理 (parentId=0, order=1) =====
  {
    menuId: 1,
    menuName: "系统管理",
    menuType: 0,
    orderNum: 1,
    parentId: 0,
    path: "/system",
    permission: null,
    metaInfo: '{"icon":"ep:management","title":"系统管理","rank":1}',
    status: 1,
  },
  {
    menuId: 2,
    menuName: "用户管理",
    menuType: 1,
    orderNum: 1,
    parentId: 1,
    path: "/system/users",
    permission: "system:user:list",
    metaInfo: '{"icon":"ep:user-filled","title":"用户管理"}',
    status: 1,
  },
  {
    menuId: 3,
    menuName: "角色管理",
    menuType: 1,
    orderNum: 2,
    parentId: 1,
    path: "/system/roles",
    permission: "system:role:list",
    metaInfo: '{"icon":"ep:user","title":"角色管理"}',
    status: 1,
  },
  {
    menuId: 4,
    menuName: "菜单管理",
    menuType: 1,
    orderNum: 3,
    parentId: 1,
    path: "/system/menus",
    permission: "system:menu:list",
    metaInfo: '{"icon":"ep:menu","title":"菜单管理"}',
    status: 1,
  },
  {
    menuId: 5,
    menuName: "部门管理",
    menuType: 1,
    orderNum: 4,
    parentId: 1,
    path: "/system/depts",
    permission: "system:dept:list",
    metaInfo: '{"icon":"fa-solid:code-branch","title":"部门管理"}',
    status: 1,
  },
  {
    // 运行时功能开关管理（#358）：默认关闭，支持用户/角色白名单与百分比灰度
    menuId: 12,
    menuName: "功能开关",
    menuType: 1,
    orderNum: 5,
    parentId: 1,
    path: "/system/feature-flags",
    permission: "system:flag:list",
    metaInfo: '{"icon":"ep:setting","title":"功能开关"}',
    status: 1,
  },
  // 日志管理 (子目录)
  {
    menuId: 9,
    menuName: "日志管理",
    menuType: 0,
    orderNum: 8,
    parentId: 1,
    path: "/system/logs",
    permission: null,
    metaInfo: '{"icon":"ep:document","title":"日志管理"}',
    status: 1,
  },
  {
    menuId: 10,
    menuName: "操作日志",
    menuType: 1,
    orderNum: 1,
    parentId: 9,
    path: "/system/logs/operation",
    permission: "monitor:operlog:list",
    metaInfo: '{"icon":"ep:document","title":"操作日志"}',
    status: 1,
  },
  {
    menuId: 11,
    menuName: "登录日志",
    menuType: 1,
    orderNum: 2,
    parentId: 9,
    path: "/system/logs/login",
    permission: "monitor:logininfor:list",
    metaInfo: '{"icon":"ep:document","title":"登录日志"}',
    status: 1,
  },
];

/** 按钮级权限（type=2） */
export const BUTTONS: Array<{
  /** 显式菜单ID；省略时按顺序从 100 开始分配 */
  menuId?: number;
  parentId: number;
  permission: string;
  menuName: string;
  orderNum: number;
}> = [
  // 用户管理按钮
  {
    parentId: 2,
    permission: "system:user:add",
    menuName: "用户新增",
    orderNum: 1,
  },
  {
    parentId: 2,
    permission: "system:user:edit",
    menuName: "用户编辑",
    orderNum: 2,
  },
  {
    parentId: 2,
    permission: "system:user:remove",
    menuName: "用户删除",
    orderNum: 3,
  },
  {
    parentId: 2,
    permission: "system:user:reset",
    menuName: "密码重置",
    orderNum: 4,
  },
  // 角色管理按钮
  {
    parentId: 3,
    permission: "system:role:add",
    menuName: "角色新增",
    orderNum: 1,
  },
  {
    parentId: 3,
    permission: "system:role:edit",
    menuName: "角色编辑",
    orderNum: 2,
  },
  {
    parentId: 3,
    permission: "system:role:remove",
    menuName: "角色删除",
    orderNum: 3,
  },
  // 菜单管理按钮
  {
    parentId: 4,
    permission: "system:menu:add",
    menuName: "菜单新增",
    orderNum: 1,
  },
  {
    parentId: 4,
    permission: "system:menu:edit",
    menuName: "菜单编辑",
    orderNum: 2,
  },
  {
    parentId: 4,
    permission: "system:menu:remove",
    menuName: "菜单删除",
    orderNum: 3,
  },
  // 部门管理按钮
  {
    parentId: 5,
    permission: "system:dept:add",
    menuName: "部门新增",
    orderNum: 1,
  },
  {
    parentId: 5,
    permission: "system:dept:edit",
    menuName: "部门编辑",
    orderNum: 2,
  },
  {
    parentId: 5,
    permission: "system:dept:remove",
    menuName: "部门删除",
    orderNum: 3,
  },
  // 日志管理按钮
  {
    menuId: 123,
    parentId: 10,
    permission: "monitor:operlog:remove",
    menuName: "操作日志删除",
    orderNum: 1,
  },
  {
    menuId: 124,
    parentId: 11,
    permission: "monitor:logininfor:remove",
    menuName: "登录日志删除",
    orderNum: 1,
  },
  // 角色授权（分配菜单/数据权限）——与 system:role:edit 分离
  {
    parentId: 3,
    permission: "system:role:grant",
    menuName: "角色授权",
    orderNum: 4,
  },
  // 功能开关按钮（显式 ID，避免自动分配 ID 随按钮增删漂移）
  {
    menuId: 125,
    parentId: 12,
    permission: "system:flag:add",
    menuName: "功能开关新增",
    orderNum: 1,
  },
  {
    menuId: 126,
    parentId: 12,
    permission: "system:flag:edit",
    menuName: "功能开关编辑",
    orderNum: 2,
  },
  {
    menuId: 127,
    parentId: 12,
    permission: "system:flag:remove",
    menuName: "功能开关删除",
    orderNum: 3,
  },
];

/** 已下线菜单的路径（整棵子树会被清理） */
export const OBSOLETE_MENU_PATHS = [
  "/system/posts",
  "/monitor",
  "/tool",
  "/system/configs",
  "/system/notices",
];

/** 已下线菜单的权限前缀 */
export const OBSOLETE_PERMISSION_PREFIXES = [
  "system:post:",
  "system:config:",
  "system:notice:",
  "monitor:server:",
  "monitor:online:",
  "monitor:cache:",
  "tool:",
];
