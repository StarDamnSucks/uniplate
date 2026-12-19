/**
 * @file E2E API 客户端辅助函数
 *
 * 通过独立的 APIRequestContext 直接调用后端接口，用于：
 * - 快速、确定性地准备测试数据（部门/角色/用户/配置）
 * - 用独立 oracle 校验页面行为（分页总数、数据权限过滤结果等）
 *
 * 默认管理员复用 worker 级共享会话（见 helpers/admin-session.ts），
 * 其他账号仍走独立 APIRequestContext 真实登录，避免单会话策略互相覆盖
 * refreshTokenHash。
 */
import { type APIRequestContext, expect } from "@playwright/test";

import {
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  E2E_API_URL,
} from "../../shared/e2e-env";
import {
  getAdminAccessToken,
  isDefaultAdminCredentials,
} from "./admin-session";

/** 后端统一响应包装 */
interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

/** 菜单树节点 */
export interface MenuTreeNode {
  menuId: string;
  menuName: string;
  permission?: string | null;
  children?: MenuTreeNode[];
}

/** 用户列表中的一行 */
export interface ApiUserRow {
  userId: string;
  username: string;
  nickname: string;
  deptId: string | null;
  deptName?: string | null;
  status: number;
  roleIds: string[];
}

/** 分页响应 */
export interface ApiPage<T> {
  rows: T[];
  total: number;
  pageNum: number;
  pageSize: number;
}

/** 构造 Bearer 请求头 */
export function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/**
 * 解析响应并断言状态码
 *
 * 失败时把响应体带进错误信息，便于定位是权限、校验还是数据冲突。
 */
async function expectStatus<T>(
  response: Awaited<ReturnType<APIRequestContext["post"]>>,
  expected: number,
  action: string,
): Promise<T> {
  const text = await response.text();
  if (response.status() !== expected) {
    throw new Error(
      `${action}失败: 期望 ${expected}，实际 ${response.status()}，响应体: ${text.slice(0, 500)}`,
    );
  }
  if (!text) return undefined as T;
  return (JSON.parse(text) as ApiEnvelope<T>).data;
}

/** 登录并返回 access token */
export async function apiLogin(
  request: APIRequestContext,
  username: string = E2E_ADMIN_USERNAME,
  password: string = E2E_ADMIN_PASSWORD,
): Promise<string> {
  // 默认管理员复用 worker 级共享会话：清理/断言用的 token 不再重复登录，
  // 也不会挤掉浏览器侧的共享会话
  if (isDefaultAdminCredentials(username, password)) {
    return getAdminAccessToken();
  }
  const response = await request.post(`${E2E_API_URL}/auth/login`, {
    data: { username, password },
  });
  const data = await expectStatus<{ accessToken: string }>(
    response,
    200,
    `登录 ${username} `,
  );
  return data.accessToken;
}

/** 当前用户信息 */
export async function apiGetMe(
  request: APIRequestContext,
  token: string,
): Promise<{ userId: string; username: string }> {
  const response = await request.get(`${E2E_API_URL}/auth/me`, {
    headers: authHeaders(token),
  });
  return expectStatus(response, 200, "获取当前用户");
}


/**
 * 清理专用删除：失败必须暴露，不能静默吞掉
 *
 * 旧实现只 catch 网络异常，403/409/500 被当成成功；afterEach 已把 ID
 * 弹出，残留数据会累积并让后续「精确计数」断言随机失败。
 */
async function deleteForCleanup(
  request: APIRequestContext,
  token: string,
  url: string,
  label: string,
): Promise<void> {
  const response = await request.delete(url, { headers: authHeaders(token) });
  const status = response.status();
  if (status === 200 || status === 204 || status === 404) return;
  const body = await response.text().catch(() => "");
  throw new Error(
    `清理${label}失败: HTTP ${status} ${body.slice(0, 200)}`,
  );
}

/** 创建部门 */
export async function apiCreateDept(
  request: APIRequestContext,
  token: string,
  data: {
    deptName: string;
    parentId?: string;
    orderNum?: number;
    leader?: string;
    phone?: string;
    email?: string;
  },
): Promise<{ deptId: string; deptName: string }> {
  const response = await request.post(`${E2E_API_URL}/sys-depts`, {
    headers: authHeaders(token),
    data,
  });
  return expectStatus(response, 201, `创建部门 ${data.deptName} `);
}

/** 删除部门（软删除，失败只记录不抛错） */
export async function apiDeleteDept(
  request: APIRequestContext,
  token: string,
  deptId: string,
): Promise<void> {
  await deleteForCleanup(
    request,
    token,
    `${E2E_API_URL}/sys-depts/${deptId}`,
    "部门",
  );
}

/** 创建角色 */
export async function apiCreateRole(
  request: APIRequestContext,
  token: string,
  data: {
    roleName: string;
    roleKey: string;
    roleSort?: number;
    dataScope?: number;
    status?: number;
  },
): Promise<{ roleId: string; roleName: string }> {
  const response = await request.post(`${E2E_API_URL}/sys-roles`, {
    headers: authHeaders(token),
    data,
  });
  return expectStatus(response, 201, `创建角色 ${data.roleName} `);
}

/** 删除角色（软删除，失败只记录不抛错） */
export async function apiDeleteRole(
  request: APIRequestContext,
  token: string,
  roleId: string,
): Promise<void> {
  await deleteForCleanup(
    request,
    token,
    `${E2E_API_URL}/sys-roles/${roleId}`,
    "角色",
  );
}

/** 获取角色已分配的菜单 ID 列表 */
export async function apiGetRoleMenus(
  request: APIRequestContext,
  token: string,
  roleId: string,
): Promise<string[]> {
  const response = await request.get(
    `${E2E_API_URL}/sys-roles/${roleId}/menus`,
    { headers: authHeaders(token) },
  );
  return expectStatus(response, 200, `获取角色 ${roleId} 菜单 `);
}

/** 全量替换角色菜单 */
export async function apiAssignRoleMenus(
  request: APIRequestContext,
  token: string,
  roleId: string,
  menuIds: string[],
): Promise<void> {
  const response = await request.put(
    `${E2E_API_URL}/sys-roles/${roleId}/menus`,
    {
      headers: authHeaders(token),
      data: { menuIds },
    },
  );
  await expectStatus(response, 200, `分配角色 ${roleId} 菜单 `);
}

/** 创建用户 */
export async function apiCreateUser(
  request: APIRequestContext,
  token: string,
  data: {
    username: string;
    nickname: string;
    password: string;
    deptId?: string;
    roleIds?: string[];
    status?: number;
    mustChangePassword?: boolean;
  },
): Promise<ApiUserRow> {
  const response = await request.post(`${E2E_API_URL}/sys-users`, {
    headers: authHeaders(token),
    data,
  });
  return expectStatus(response, 201, `创建用户 ${data.username} `);
}

/** 更新用户 */
export async function apiUpdateUser(
  request: APIRequestContext,
  token: string,
  userId: string,
  data: Record<string, unknown>,
): Promise<ApiUserRow> {
  const response = await request.patch(`${E2E_API_URL}/sys-users/${userId}`, {
    headers: authHeaders(token),
    data,
  });
  return expectStatus(response, 200, `更新用户 ${userId} `);
}

/** 重置用户密码（独立接口，要求 system:user:reset） */
export async function apiResetUserPassword(
  request: APIRequestContext,
  token: string,
  userId: string,
  password: string,
): Promise<void> {
  const response = await request.patch(
    `${E2E_API_URL}/sys-users/${userId}/password`,
    {
      headers: authHeaders(token),
      data: { password },
    },
  );
  await expectStatus(response, 200, `重置用户 ${userId} 密码`);
}

/** 删除用户（软删除，失败只记录不抛错） */
export async function apiDeleteUser(
  request: APIRequestContext,
  token: string,
  userId: string,
): Promise<void> {
  await deleteForCleanup(
    request,
    token,
    `${E2E_API_URL}/sys-users/${userId}`,
    "用户",
  );
}

/** 查询用户列表 */
export async function apiListUsers(
  request: APIRequestContext,
  token: string,
  params: Record<string, string | number> = {},
): Promise<ApiPage<ApiUserRow>> {
  const response = await request.get(`${E2E_API_URL}/sys-users`, {
    headers: authHeaders(token),
    params: { pageNum: 1, pageSize: 10, ...params },
  });
  return expectStatus(response, 200, "查询用户列表 ");
}

/** 创建菜单 */
export async function apiCreateMenu(
  request: APIRequestContext,
  token: string,
  data: {
    menuName: string;
    menuType?: number;
    parentId?: string;
    orderNum?: number;
    path?: string;
    permission?: string;
  },
): Promise<{ menuId: string; menuName: string }> {
  const response = await request.post(`${E2E_API_URL}/sys-menus`, {
    headers: authHeaders(token),
    data,
  });
  return expectStatus(response, 201, `创建菜单 ${data.menuName} `);
}

/** 删除菜单（失败只记录不抛错） */
export async function apiDeleteMenu(
  request: APIRequestContext,
  token: string,
  menuId: string,
): Promise<void> {
  await deleteForCleanup(
    request,
    token,
    `${E2E_API_URL}/sys-menus/${menuId}`,
    "菜单",
  );
}

/** 获取菜单树 */
export async function apiGetMenuTree(
  request: APIRequestContext,
  token: string,
  menuType?: number,
): Promise<MenuTreeNode[]> {
  const response = await request.get(`${E2E_API_URL}/sys-menus/tree`, {
    headers: authHeaders(token),
    params: menuType === undefined ? {} : { menuType },
  });
  return expectStatus(response, 200, "获取菜单树 ");
}

/** 按权限标识查找菜单节点 ID（不包含祖先） */
export async function apiFindMenuIdByPermission(
  request: APIRequestContext,
  token: string,
  permission: string,
): Promise<string> {
  // 导航树不含按钮权限，需额外查询 menuType=2
  const trees = await Promise.all([
    apiGetMenuTree(request, token),
    apiGetMenuTree(request, token, 2),
  ]);
  let found = "";
  const visit = (nodes: MenuTreeNode[]) => {
    for (const node of nodes) {
      if (node.permission === permission) {
        found = node.menuId;
        return;
      }
      if (node.children?.length) visit(node.children);
    }
  };
  for (const tree of trees) visit(tree);
  expect(found, `菜单树中未找到权限: ${permission}`).not.toBe("");
  return found;
}

/**
 * 按权限标识查找菜单 ID，并自动补齐祖先节点
 *
 * 直接写死 seed 里的 menuId 会在 seed 调整后失效；
 * 这里通过真实菜单树解析，保证角色能拿到可访问的父级目录。
 */
export async function apiFindMenuIdsByPermissions(
  request: APIRequestContext,
  token: string,
  permissions: string[],
): Promise<string[]> {
  // 导航树包含目录/菜单，menuType=2 的树包含按钮及祖先
  const trees = await Promise.all([
    apiGetMenuTree(request, token),
    apiGetMenuTree(request, token, 2),
  ]);
  const wanted = new Set(permissions);
  const result = new Set<string>();

  const visit = (nodes: MenuTreeNode[], ancestors: string[]) => {
    for (const node of nodes) {
      const path = [...ancestors, node.menuId];
      if (node.permission && wanted.has(node.permission)) {
        for (const id of path) result.add(id);
      }
      if (node.children?.length) visit(node.children, path);
    }
  };

  for (const tree of trees) visit(tree, []);
  expect(
    result.size,
    `菜单树中未找到权限: ${permissions.join(", ")}`,
  ).toBeGreaterThan(0);
  return [...result];
}

/** 查询登录日志 */
export async function apiListLoginLogs(
  request: APIRequestContext,
  token: string,
  params: Record<string, string | number> = {},
): Promise<ApiPage<Record<string, unknown>>> {
  const response = await request.get(`${E2E_API_URL}/sys-logs/logins`, {
    headers: authHeaders(token),
    params: { pageNum: 1, pageSize: 10, ...params },
  });
  return expectStatus(response, 200, "查询登录日志 ");
}

/** 查询操作日志 */
export async function apiListOperationLogs(
  request: APIRequestContext,
  token: string,
  params: Record<string, string | number> = {},
): Promise<
  ApiPage<{ operationId: string; requestModule: string; businessType: number }>
> {
  const response = await request.get(`${E2E_API_URL}/sys-logs/operations`, {
    headers: authHeaders(token),
    params: { pageNum: 1, pageSize: 10, ...params },
  });
  return expectStatus(response, 200, "查询操作日志 ");
}

/** 查询操作日志详情 */
export async function apiGetOperationLogDetail(
  request: APIRequestContext,
  token: string,
  operationId: string,
): Promise<Record<string, unknown>> {
  const response = await request.get(
    `${E2E_API_URL}/sys-logs/operations/${operationId}`,
    { headers: authHeaders(token) },
  );
  return expectStatus(response, 200, `查询操作日志 ${operationId} 详情 `);
}
