/**
 * @file k6 setup：登录一次并采集可复用的测试数据 ID
 *
 * VU 之间共享 setup 的返回值（每个 VU 拿到自己的副本）。Access Token 15 分钟
 * 过期，长时压测由 scenario 在每个 VU 内按 TOKEN_TTL_MS 重新登录，不依赖这里
 * 的初始 token 一直有效。
 */

import { login } from "./auth.js";
import { get, parseJson } from "./client.js";
import { sampleBefore } from "./metrics.js";

/**
 * 拉取分页列表的 rows
 *
 * setup 阶段的失败不应让整轮压测静默跑空：返回空数组并在 summary 里可见，
 * 由 scenario 的 pick() 安全跳过对应场景。
 *
 * @param {string} path - 列表接口路径
 * @param {string} token - Access Token
 * @returns {any[]} 列表行
 */
function fetchRows(path, token) {
  const response = get(path, {
    token,
    tags: { name: "setup_list", kind: "read" },
  });
  const body = parseJson(response);
  const data = body && body.data ? body.data : null;
  return data && Array.isArray(data.rows) ? data.rows : [];
}

/**
 * 递归收集菜单树 ID
 *
 * @param {any[]} nodes - 菜单树节点
 * @param {string[]} [out] - 累加结果
 * @returns {string[]} 全部 menuId
 */
function flattenMenuIds(nodes, out = []) {
  for (const node of nodes || []) {
    if (node && node.menuId !== undefined) out.push(String(node.menuId));
    if (node && Array.isArray(node.children)) {
      flattenMenuIds(node.children, out);
    }
  }
  return out;
}

/**
 * k6 setup 入口
 *
 * @returns {object} VU 共享数据
 */
export function setup() {
  const { token } = login({ name: "setup_login", kind: "login" });
  if (!token) {
    throw new Error(
      "管理员登录失败：请确认 API 已启动、账号密码正确，且目标不是生产库",
    );
  }

  const users = fetchRows("/sys-users?pageNum=1&pageSize=100", token);
  const roles = fetchRows("/sys-roles?pageNum=1&pageSize=100", token);

  const menuResponse = get("/sys-menus/tree", {
    token,
    tags: { name: "setup_menu_tree", kind: "read" },
  });
  const menuBody = parseJson(menuResponse);

  return {
    token,
    userIds: users
      .map((row) => (row && row.userId !== undefined ? String(row.userId) : ""))
      .filter(Boolean),
    // 内置 admin 角色受保护，写场景只动普通角色
    roleIds: roles
      .filter((row) => row && row.roleKey !== "admin")
      .map((row) => String(row.roleId))
      .filter(Boolean),
    menuIds: flattenMenuIds(menuBody && menuBody.data),
    ...sampleBefore(),
  };
}
