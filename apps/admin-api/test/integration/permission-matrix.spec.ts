/**
 * @file 路由 × 权限点矩阵集成测试
 *
 * 目的：防止「把 A 权限写成 B 权限」时全绿通过。
 * 对每个代表性路由：
 * - 只持有正确权限的角色必须通过守卫（非 403）；
 * - 只持有相邻错误权限的角色必须被拒绝（403）。
 *
 * 正向请求使用空 body / 不存在 ID，保证不实际修改数据；状态码只断言
 * 是否被权限守卫拦截，业务层的 400/404 属正常通过。
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import * as bcrypt from "bcryptjs";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

const PASSWORD = "Matrix12345";
const MISSING_ID = "999999999";

type Method = "get" | "post" | "patch" | "put" | "delete";

interface MatrixCase {
  name: string;
  method: Method;
  path: string;
  /** 路由声明的正确权限 */
  permission: string;
  /** 同模块的相邻错误权限 */
  wrongPermission: string;
  body?: Record<string, unknown>;
  /**
   * @RequireAnyPermissions 路由的其它合法分支：
   * 每条都必须让请求通过（证明 or 语义没有退化）。
   */
  anyOfAlternatives?: string[];
}

/** 正向请求允许的状态码：只要不是鉴权失败或服务端错误即视为通过 */
const DEFAULT_ALLOWED = [200, 201, 204, 400, 404, 409];

const CASES: MatrixCase[] = [
  {
    name: "用户列表",
    method: "get",
    path: "/sys-users",
    permission: "system:user:list",
    wrongPermission: "system:user:add",
  },
  {
    name: "用户新增",
    method: "post",
    path: "/sys-users",
    permission: "system:user:add",
    wrongPermission: "system:user:list",
    body: {},
  },
  {
    name: "用户编辑",
    method: "patch",
    path: `/sys-users/${MISSING_ID}`,
    permission: "system:user:edit",
    wrongPermission: "system:user:add",
    body: { nickname: "x" },
  },
  {
    name: "用户重置密码",
    method: "patch",
    path: `/sys-users/${MISSING_ID}/password`,
    permission: "system:user:reset",
    wrongPermission: "system:user:edit",
    body: { password: "Str0ngPass123" },
  },
  {
    name: "用户删除",
    method: "delete",
    path: `/sys-users/${MISSING_ID}`,
    permission: "system:user:remove",
    wrongPermission: "system:user:edit",
  },
  {
    name: "用户批量改状态",
    method: "patch",
    path: "/sys-users/batch/status",
    permission: "system:user:edit",
    wrongPermission: "system:user:add",
    body: { ids: [MISSING_ID], status: 1 },
  },
  {
    name: "用户批量删除",
    method: "delete",
    path: "/sys-users/batch",
    permission: "system:user:remove",
    wrongPermission: "system:user:edit",
    body: { ids: [MISSING_ID] },
  },
  {
    name: "角色列表",
    method: "get",
    path: "/sys-roles",
    permission: "system:role:list",
    wrongPermission: "system:role:add",
  },
  {
    name: "角色新增",
    method: "post",
    path: "/sys-roles",
    permission: "system:role:add",
    wrongPermission: "system:role:list",
    body: {},
  },
  {
    name: "角色编辑",
    method: "patch",
    path: `/sys-roles/${MISSING_ID}`,
    permission: "system:role:edit",
    wrongPermission: "system:role:add",
    body: { roleName: "x" },
  },
  {
    name: "角色删除",
    method: "delete",
    path: `/sys-roles/${MISSING_ID}`,
    permission: "system:role:remove",
    wrongPermission: "system:role:edit",
  },
  {
    name: "角色菜单授权",
    method: "put",
    path: `/sys-roles/${MISSING_ID}/menus`,
    permission: "system:role:grant",
    wrongPermission: "system:role:edit",
    body: { menuIds: ["1"] },
  },
  {
    name: "角色已授权菜单查询",
    method: "get",
    path: `/sys-roles/${MISSING_ID}/menus`,
    permission: "system:role:grant",
    wrongPermission: "system:role:list",
  },
  {
    name: "角色已授权部门查询",
    method: "get",
    path: `/sys-roles/${MISSING_ID}/depts`,
    permission: "system:role:grant",
    wrongPermission: "system:role:list",
  },
  {
    name: "角色选项（任一枚举权限）",
    method: "get",
    path: "/sys-roles/options",
    permission: "system:role:add",
    wrongPermission: "system:role:remove",
    anyOfAlternatives: [
      "system:user:add",
      "system:user:edit",
      "system:role:edit",
    ],
  },
  {
    name: "角色数据权限授权",
    method: "put",
    path: `/sys-roles/${MISSING_ID}/depts`,
    permission: "system:role:grant",
    wrongPermission: "system:role:edit",
    body: { deptIds: ["1"] },
  },
  {
    name: "菜单列表",
    method: "get",
    path: "/sys-menus",
    permission: "system:menu:list",
    wrongPermission: "system:menu:add",
  },
  {
    name: "菜单新增",
    method: "post",
    path: "/sys-menus",
    permission: "system:menu:add",
    wrongPermission: "system:menu:list",
    body: {},
  },
  {
    name: "菜单编辑",
    method: "patch",
    path: `/sys-menus/${MISSING_ID}`,
    permission: "system:menu:edit",
    wrongPermission: "system:menu:add",
    body: { menuName: "x" },
  },
  {
    name: "菜单删除",
    method: "delete",
    path: `/sys-menus/${MISSING_ID}`,
    permission: "system:menu:remove",
    wrongPermission: "system:menu:edit",
  },
  {
    name: "部门列表",
    method: "get",
    path: "/sys-depts",
    permission: "system:dept:list",
    wrongPermission: "system:dept:add",
  },
  {
    name: "部门新增",
    method: "post",
    path: "/sys-depts",
    permission: "system:dept:add",
    wrongPermission: "system:dept:list",
    body: {},
  },
  {
    name: "部门编辑",
    method: "patch",
    path: `/sys-depts/${MISSING_ID}`,
    permission: "system:dept:edit",
    wrongPermission: "system:dept:add",
    body: { deptName: "x" },
  },
  {
    name: "部门删除",
    method: "delete",
    path: `/sys-depts/${MISSING_ID}`,
    permission: "system:dept:remove",
    wrongPermission: "system:dept:edit",
  },
  {
    name: "部门选项（任一枚举权限）",
    method: "get",
    path: "/sys-depts/options",
    permission: "system:dept:list",
    wrongPermission: "system:dept:remove",
    anyOfAlternatives: [
      "system:user:add",
      "system:user:edit",
      "system:role:add",
      "system:role:edit",
    ],
  },
  {
    name: "功能开关列表",
    method: "get",
    path: "/sys-feature-flags",
    permission: "system:flag:list",
    wrongPermission: "system:flag:add",
  },
  {
    name: "功能开关新增",
    method: "post",
    path: "/sys-feature-flags",
    permission: "system:flag:add",
    wrongPermission: "system:flag:list",
    body: {},
  },
  {
    name: "功能开关编辑",
    method: "patch",
    path: `/sys-feature-flags/${MISSING_ID}`,
    permission: "system:flag:edit",
    wrongPermission: "system:flag:add",
    body: { enabled: true },
  },
  {
    name: "功能开关删除",
    method: "delete",
    path: `/sys-feature-flags/${MISSING_ID}`,
    permission: "system:flag:remove",
    wrongPermission: "system:flag:edit",
  },
  {
    name: "操作日志列表",
    method: "get",
    path: "/sys-logs/operations",
    permission: "monitor:operlog:list",
    wrongPermission: "monitor:operlog:remove",
  },
  {
    name: "操作日志详情",
    method: "get",
    path: `/sys-logs/operations/${MISSING_ID}`,
    permission: "monitor:operlog:list",
    wrongPermission: "monitor:operlog:remove",
  },
  {
    name: "操作日志删除",
    method: "delete",
    path: `/sys-logs/operations/${MISSING_ID}`,
    permission: "monitor:operlog:remove",
    wrongPermission: "monitor:operlog:list",
  },
  {
    name: "操作日志批量清理",
    method: "delete",
    path: "/sys-logs/operations/batch",
    permission: "monitor:operlog:remove",
    wrongPermission: "monitor:operlog:list",
  },
  {
    name: "登录日志列表",
    method: "get",
    path: "/sys-logs/logins",
    permission: "monitor:logininfor:list",
    wrongPermission: "monitor:logininfor:remove",
  },
  {
    name: "登录日志删除",
    method: "delete",
    path: `/sys-logs/logins/${MISSING_ID}`,
    permission: "monitor:logininfor:remove",
    wrongPermission: "monitor:logininfor:list",
  },
  {
    name: "登录日志批量清理",
    method: "delete",
    path: "/sys-logs/logins/batch",
    permission: "monitor:logininfor:remove",
    wrongPermission: "monitor:logininfor:list",
  },
  {
    name: "日志清理任务查询（操作日志清理权限）",
    method: "get",
    path: `/sys-logs/cleanup-tasks/${MISSING_ID}`,
    permission: "monitor:operlog:remove",
    wrongPermission: "monitor:operlog:list",
    anyOfAlternatives: ["monitor:logininfor:remove"],
  },
  {
    name: "用户敏感字段查看",
    method: "get",
    path: `/sys-users/${MISSING_ID}/sensitive`,
    permission: "system:user:list",
    wrongPermission: "system:user:add",
  },
  {
    name: "部门敏感字段查看",
    method: "get",
    path: `/sys-depts/${MISSING_ID}/sensitive`,
    permission: "system:dept:list",
    wrongPermission: "system:dept:add",
  },
  {
    name: "登录日志敏感字段查看",
    method: "get",
    path: `/sys-logs/logins/${MISSING_ID}/sensitive`,
    permission: "monitor:logininfor:list",
    wrongPermission: "monitor:logininfor:remove",
  },
  {
    name: "解除登录锁定",
    method: "post",
    path: "/auth/unlock",
    permission: "system:user:edit",
    wrongPermission: "system:user:reset",
    body: { username: "itest_matrix_nobody" },
  },
  {
    name: "菜单列表（role:grant 分支）",
    method: "get",
    path: "/sys-menus",
    permission: "system:role:grant",
    wrongPermission: "system:role:list",
    anyOfAlternatives: ["system:menu:list"],
  },
];

describe("路由 × 权限点矩阵（真实权限守卫）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let caseNo = 0;
  const tokenByPermission = new Map<string, string>();
  const createdMenuIds: string[] = [];
  const createdRoleIds: string[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    app = await createIntegrationApp({
      modules: [ControllersModule],
      mockAuth: false,
      realPermissions: true,
    });
    ({ prisma, redis } = getTestServices(app));
  });

  afterAll(async () => {
    // 矩阵用例会为真实权限码创建菜单/角色/用户；必须清理，
    // 否则后续 SQL fixture 插入相同 permission 会撞唯一索引。
    const menus = createdMenuIds.join(",");
    const roles = createdRoleIds.join(",");
    const users = createdUserIds.join(",");
    if (roles || menus) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role_menu WHERE role_id IN (${roles || "0"}) OR menu_id IN (${menus || "0"})`,
      );
    }
    if (users || roles) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user_role WHERE user_id IN (${users || "0"}) OR role_id IN (${roles || "0"})`,
      );
    }
    if (users) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user WHERE user_id IN (${users})`,
      );
    }
    if (roles) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role WHERE role_id IN (${roles})`,
      );
    }
    if (menus) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_menu WHERE menu_id IN (${menus})`,
      );
    }
    await app?.close();
  });

  async function createRoleWithPermissions(
    roleKey: string,
    permissions: string[],
  ) {
    const role = await prisma.sysRole.create({
      data: {
        roleName: roleKey.slice(0, 32),
        roleKey,
        roleSort: 1,
        dataScope: 1,
        status: 1,
      },
    });
    createdRoleIds.push(String(role.roleId));
    for (const permission of permissions) {
      // 权限标识全局唯一：复用已有菜单，避免重复创建触发唯一索引
      let menu = await prisma.sysMenu.findFirst({ where: { permission } });
      if (!menu) {
        menu = await prisma.sysMenu.create({
          data: {
            menuName: `${roleKey}_${permission}`.slice(0, 64),
            menuType: 2,
            orderNum: 0,
            parentId: BigInt(0),
            permission,
            status: 1,
            metaInfo: "{}",
          },
        });
        createdMenuIds.push(String(menu.menuId));
      }
      await prisma.sysRoleMenu.create({
        data: { roleId: role.roleId, menuId: menu.menuId },
      });
    }
    return role;
  }

  async function tokenFor(permission: string): Promise<string> {
    const cached = tokenByPermission.get(permission);
    if (cached) return cached;

    caseNo += 1;
    const username = `itest_perm_${Date.now()}_${caseNo}`;
    const role = await createRoleWithPermissions(`itest_perm_${caseNo}`, [
      permission,
    ]);
    const user = await prisma.sysUser.create({
      data: {
        username,
        nickname: "权限矩阵",
        password: await bcrypt.hash(PASSWORD, 4),
        status: 1,
        isAdmin: false,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(String(user.userId));
    await prisma.sysUserRole.create({
      data: { userId: user.userId, roleId: role.roleId },
    });
    // 防止复用旧 ID 时命中上一个测试文件的权限缓存
    await redis
      .getClient()
      .del(`perm:user:${user.userId}`, `cache:datascope:${user.userId}`);

    const response = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username, password: PASSWORD });
    expect(response.status).toBe(200);
    const token = response.body.data.accessToken as string;
    tokenByPermission.set(permission, token);
    return token;
  }

  async function call(c: MatrixCase, token: string) {
    const agent = request(app.getHttpServer());
    const method = c.method;
    let req = agent[method](c.path).set("Authorization", `Bearer ${token}`);
    if (c.body) req = req.send(c.body);
    return req;
  }

  it.each(CASES)("$name：正确权限通过、相邻权限 403", async (c) => {
    const allowed = await call(c, await tokenFor(c.permission));
    // 允许业务层返回 2xx/400/404/409；401/403/5xx 一律视为失败，
    // 避免「守卫写错但服务端自己也炸了」被当成通过。
    expect(
      DEFAULT_ALLOWED,
      `正确权限 ${c.permission} 被拒绝（${allowed.status}: ${JSON.stringify(allowed.body)}）`,
    ).toContain(allowed.status);

    // @RequireAnyPermissions：每一个合法分支都必须真正放行，
    // 否则「任一条权限退化」在矩阵里不可见。
    for (const alternative of c.anyOfAlternatives ?? []) {
      const viaAlternative = await call(c, await tokenFor(alternative));
      expect(
        DEFAULT_ALLOWED,
        `anyOf 分支 ${alternative} 被拒绝（${viaAlternative.status}: ${JSON.stringify(viaAlternative.body)}）`,
      ).toContain(viaAlternative.status);
    }

    const denied = await call(c, await tokenFor(c.wrongPermission));
    expect(
      denied.status,
      `错误权限 ${c.wrongPermission} 竟被放行（${denied.status}）`,
    ).toBe(403);
  });
});
