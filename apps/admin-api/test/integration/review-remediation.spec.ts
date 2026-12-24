/**
 * @file 审查整改集成测试
 *
 * 使用真实 JwtAuthGuard + PermissionsGuard 验证：
 * - 非超管不能修改超管账号
 * - 数据权限限制写操作
 * - 菜单权限唯一冲突返回 409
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

const PASSWORD = "Review12345";

describe("审查整改集成测试（真实权限守卫）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let editRoleId: bigint;
  const ts = Date.now();

  beforeAll(async () => {
    app = await createIntegrationApp({
      modules: [ControllersModule],
      mockAuth: false,
      realPermissions: true,
    });
    ({ prisma, redis } = getTestServices(app));
    const role = await createRoleWithPermissions(
      `itest_rev_edit_${ts}`,
      ["system:user:edit", "system:user:reset"],
      3,
    );
    editRoleId = role.roleId;
  });

  afterAll(async () => {
    // 清理本文件创建的测试数据：此前只关闭 app，残留用户/角色/菜单/部门
    // 会污染后续用例（例如按 username 精确计数、权限码唯一索引冲突）。
    // 统一用 itest_rev_ 前缀定位，避免误删种子数据。
    const prefix = "itest_rev_%";
    try {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user_role ur
          USING sys_user u, sys_role r
          WHERE (ur.user_id = u.user_id AND u.username LIKE $1)
             OR (ur.role_id = r.role_id AND r.role_key LIKE $1)`,
        prefix,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role_menu rm
          USING sys_role r
          WHERE rm.role_id = r.role_id AND r.role_key LIKE $1`,
        prefix,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role_dept rd
          USING sys_role r
          WHERE rd.role_id = r.role_id AND r.role_key LIKE $1`,
        prefix,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user WHERE username LIKE $1`,
        prefix,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role WHERE role_key LIKE $1`,
        prefix,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_menu WHERE menu_name LIKE $1`,
        prefix,
      );
      // 部门按深度倒序删除，避免父节点被先删触发子节点守卫
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_dept WHERE dept_id IN (
            SELECT dept_id FROM sys_dept
            WHERE dept_name LIKE $1
            ORDER BY length(ancestors) DESC
          )`,
        prefix,
      );
    } catch {
      // 清理失败不应掩盖用例本身的断言结果
    }
    await app?.close();
  });

  async function createUser(options: {
    username: string;
    isAdmin?: boolean;
    deptId?: bigint;
  }) {
    return prisma.sysUser.create({
      data: {
        username: options.username,
        nickname: "T",
        password: await bcrypt.hash(PASSWORD, 4),
        status: 1,
        isAdmin: options.isAdmin ?? false,
        ...(options.deptId !== undefined ? { deptId: options.deptId } : {}),
        mustChangePassword: false,
      },
    });
  }

  async function login(username: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username, password: PASSWORD });
    expect(response.status).toBe(200);
    return response.body.data.accessToken as string;
  }

  async function createRoleWithPermission(
    roleKey: string,
    permission: string,
    dataScope = 1,
  ) {
    const role = await prisma.sysRole.create({
      data: {
        roleName: roleKey.slice(0, 32),
        roleKey,
        roleSort: 1,
        dataScope,
        status: 1,
      },
    });
    const menu = await prisma.sysMenu.create({
      data: {
        menuName: roleKey,
        menuType: 2,
        orderNum: 0,
        parentId: BigInt(0),
        permission,
        status: 1,
        metaInfo: "{}",
      },
    });
    await prisma.sysRoleMenu.create({
      data: { roleId: role.roleId, menuId: menu.menuId },
    });
    return { role, menu };
  }

  async function createRoleWithPermissions(
    roleKey: string,
    permissions: string[],
    dataScope = 1,
  ) {
    const role = await prisma.sysRole.create({
      data: {
        roleName: roleKey.slice(0, 32),
        roleKey,
        roleSort: 1,
        dataScope,
        status: 1,
      },
    });
    for (const permission of permissions) {
      // 权限标识全局唯一：多个测试角色共享同一权限时复用已有菜单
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
      }
      await prisma.sysRoleMenu.create({
        data: { roleId: role.roleId, menuId: menu.menuId },
      });
    }
    return role;
  }

  async function clearUserCaches(userId: bigint) {
    const client = redis.getClient();
    await client.del(`perm:user:${userId}`, `cache:datascope:${userId}`);
  }

  it("非超管不能重置超管密码", async () => {
    const dept = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_dept_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const operator = await createUser({
      username: `itest_rev_operator_${ts}`,
      deptId: dept.deptId,
    });
    await prisma.sysUserRole.create({
      data: { userId: operator.userId, roleId: editRoleId },
    });
    const targetAdmin = await createUser({
      username: `itest_rev_admin_${ts}`,
      isAdmin: true,
      deptId: dept.deptId,
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const response = await request(app.getHttpServer())
      .patch(`/sys-users/${targetAdmin.userId}/password`)
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "Another123" });

    expect(response.status).toBe(403);
    expect(response.body.message).toContain("超级管理员");
  });

  it("只有 user:edit 的用户不能调用重置密码接口", async () => {
    const dept = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_reset_dept_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const role = await createRoleWithPermissions(
      `itest_rev_reset_edit_${ts}`,
      ["system:user:edit"],
      3,
    );
    const operator = await createUser({
      username: `itest_rev_reset_operator_${ts}`,
      deptId: dept.deptId,
    });
    const target = await createUser({
      username: `itest_rev_reset_target_${ts}`,
      deptId: dept.deptId,
    });
    await prisma.sysUserRole.create({
      data: { userId: operator.userId, roleId: role.roleId },
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const response = await request(app.getHttpServer())
      .patch(`/sys-users/${target.userId}/password`)
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "Another123" });

    expect(response.status).toBe(403);
  });

  it("scope=3 用户不能修改其他部门用户", async () => {
    const deptA = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_dept_a_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const deptB = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_dept_b_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const operator = await createUser({
      username: `itest_rev_scope_op_${ts}`,
      deptId: deptA.deptId,
    });
    await prisma.sysUserRole.create({
      data: { userId: operator.userId, roleId: editRoleId },
    });
    const target = await createUser({
      username: `itest_rev_scope_target_${ts}`,
      deptId: deptB.deptId,
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const response = await request(app.getHttpServer())
      .patch(`/sys-users/${target.userId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ nickname: "越权修改" });

    expect(response.status).toBe(404);
  });

  it("重复菜单权限应返回 409", async () => {
    const admin = await createUser({
      username: `itest_rev_menu_admin_${ts}`,
      isAdmin: true,
    });
    const token = await login(admin.username);

    const first = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({
        menuName: `itest_rev_menu_${ts}`,
        menuType: 2,
        parentId: "0",
        permission: "system:review:add",
      });
    expect(first.status).toBe(201);

    const duplicate = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({
        menuName: `itest_rev_menu_dup_${ts}`,
        menuType: 2,
        parentId: "0",
        permission: "system:review:add",
      });

    expect(duplicate.status).toBe(409);
  });

  it("role:edit 不能分配菜单，role:grant 才能分配", async () => {
    const targetRole = await prisma.sysRole.create({
      data: {
        roleName: `itest_rev_target_${ts}`,
        roleKey: `itest_rev_target_${ts}`,
        roleSort: 1,
        dataScope: 1,
        status: 1,
      },
    });
    const targetMenu = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_grant_menu_${ts}`,
        menuType: 2,
        orderNum: 1,
        parentId: BigInt(0),
        permission: `system:review:grant_${ts}`,
        status: 1,
      },
    });

    const { role: editOnlyRole } = await createRoleWithPermission(
      `itest_rev_edit_only_${ts}`,
      "system:role:edit",
    );
    const editor = await createUser({
      username: `itest_rev_editor_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: editor.userId, roleId: editOnlyRole.roleId },
    });
    await clearUserCaches(editor.userId);
    const editorToken = await login(editor.username);

    const denied = await request(app.getHttpServer())
      .put(`/sys-roles/${targetRole.roleId}/menus`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ menuIds: [String(targetMenu.menuId)] });
    expect(denied.status).toBe(403);

    const { role: grantRole } = await createRoleWithPermission(
      `itest_rev_grant_${ts}`,
      "system:role:grant",
    );
    // 非超管只能授予自己已拥有的权限：把目标菜单挂到授权角色上，
    // 让授权者「拥有」该菜单的权限标识。
    await prisma.sysRoleMenu.create({
      data: { roleId: grantRole.roleId, menuId: targetMenu.menuId },
    });
    const granter = await createUser({
      username: `itest_rev_granter_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: granter.userId, roleId: grantRole.roleId },
    });
    await clearUserCaches(granter.userId);
    const granterToken = await login(granter.username);

    const allowed = await request(app.getHttpServer())
      .put(`/sys-roles/${targetRole.roleId}/menus`)
      .set("Authorization", `Bearer ${granterToken}`)
      .send({ menuIds: [String(targetMenu.menuId)] });
    expect(allowed.status).toBe(200);
  });

  it("menu:edit 不能改写菜单权限标识，但仍可维护名称", async () => {
    const role = await createRoleWithPermissions(
      `itest_rev_menu_editor_${ts}`,
      ["system:menu:edit"],
    );
    const editor = await createUser({
      username: `itest_rev_menu_editor_user_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: editor.userId, roleId: role.roleId },
    });
    const ownMenu = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_own_menu_${ts}`,
        menuType: 2,
        orderNum: 1,
        parentId: BigInt(0),
        permission: `system:rev:own_${ts}`,
        status: 1,
        metaInfo: "{}",
        // 非超管只能维护自己创建的菜单
        creatorId: editor.userId,
      },
    });
    await prisma.sysRoleMenu.create({
      data: { roleId: role.roleId, menuId: ownMenu.menuId },
    });
    await clearUserCaches(editor.userId);
    const token = await login(editor.username);

    const denied = await request(app.getHttpServer())
      .patch(`/sys-menus/${ownMenu.menuId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ permission: "system:role:grant" });
    expect(denied.status).toBe(403);

    const allowed = await request(app.getHttpServer())
      .patch(`/sys-menus/${ownMenu.menuId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ menuName: `itest_rev_own_menu_new_${ts}` });
    expect(allowed.status).toBe(200);
  });

  it("menu:add 非超管创建菜单不能设置敏感字段", async () => {
    const role = await createRoleWithPermissions(
      `itest_rev_menu_creator_${ts}`,
      ["system:menu:add"],
    );
    const creator = await createUser({
      username: `itest_rev_menu_creator_user_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: creator.userId, roleId: role.roleId },
    });
    await clearUserCaches(creator.userId);
    const token = await login(creator.username);

    const forbiddenPayloads = [
      {
        menuName: `itest_rev_menu_path_${ts}`,
        path: "/itest-rev-phish",
      },
      {
        menuName: `itest_rev_menu_type_${ts}`,
        menuType: 1,
      },
      {
        menuName: `itest_rev_menu_status_${ts}`,
        status: 0,
      },
      {
        menuName: `itest_rev_menu_meta_${ts}`,
        metaInfo: '{"icon":"shield"}',
      },
    ];
    for (const payload of forbiddenPayloads) {
      const denied = await request(app.getHttpServer())
        .post("/sys-menus")
        .set("Authorization", `Bearer ${token}`)
        .send(payload);
      expect(denied.status).toBe(403);
    }

    const allowed = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({ menuName: `itest_rev_menu_default_${ts}` });
    expect(allowed.status).toBe(201);
  });

  it("非超管不能把自己不可见的菜单分配给可管理角色", async () => {
    const granterRole = await createRoleWithPermissions(
      `itest_rev_invisible_granter_${ts}`,
      ["system:role:grant"],
    );
    const granter = await createUser({
      username: `itest_rev_invisible_granter_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: granter.userId, roleId: granterRole.roleId },
    });
    await clearUserCaches(granter.userId);
    const token = await login(granter.username);

    const targetRole = await prisma.sysRole.create({
      data: {
        roleName: `itest_rev_invisible_target_${ts}`.slice(0, 32),
        roleKey: `itest_rev_invisible_target_${ts}`,
        roleSort: 1,
        dataScope: 5,
        status: 1,
      },
    });
    const hiddenMenu = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_hidden_menu_${ts}`,
        menuType: 0,
        orderNum: 1,
        parentId: BigInt(0),
        status: 1,
      },
    });

    const denied = await request(app.getHttpServer())
      .put(`/sys-roles/${targetRole.roleId}/menus`)
      .set("Authorization", `Bearer ${token}`)
      .send({ menuIds: [String(hiddenMenu.menuId)] });
    expect(denied.status).toBe(403);
    expect(
      await prisma.sysRoleMenu.count({
        where: { roleId: targetRole.roleId, menuId: hiddenMenu.menuId },
      }),
    ).toBe(0);
  });

  it("dept:edit 不能操作数据范围外部门或移动部门", async () => {
    const deptA = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_dept_scope_a_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const deptB = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_dept_scope_b_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const role = await createRoleWithPermissions(
      `itest_rev_dept_editor_${ts}`,
      ["system:dept:edit"],
      3,
    );
    const operator = await createUser({
      username: `itest_rev_dept_op_${ts}`,
      deptId: deptA.deptId,
    });
    await prisma.sysUserRole.create({
      data: { userId: operator.userId, roleId: role.roleId },
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const outOfScope = await request(app.getHttpServer())
      .patch(`/sys-depts/${deptB.deptId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ deptName: `itest_rev_dept_hack_${ts}` });
    expect(outOfScope.status).toBe(403);

    const moveOut = await request(app.getHttpServer())
      .patch(`/sys-depts/${deptA.deptId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ parentId: String(deptB.deptId) });
    expect(moveOut.status).toBe(403);

    const createTop = await request(app.getHttpServer())
      .post("/sys-depts")
      .set("Authorization", `Bearer ${token}`)
      .send({ deptName: `itest_rev_dept_top_${ts}`, parentId: "0" });
    expect(createTop.status).toBe(403);
  });

  it("role:edit 修改数据权限范围需要 role:grant，department 需走授权接口", async () => {
    const targetRole = await prisma.sysRole.create({
      data: {
        roleName: `itest_rev_scope_target_${ts}`.slice(0, 32),
        roleKey: `itest_rev_scope_target_${ts}`,
        roleSort: 1,
        dataScope: 5,
        status: 1,
      },
    });
    const editOnly = await createRoleWithPermissions(
      `itest_rev_scope_edit_${ts}`,
      ["system:role:edit"],
    );
    const editor = await createUser({
      username: `itest_rev_scope_editor_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: editor.userId, roleId: editOnly.roleId },
    });
    await clearUserCaches(editor.userId);
    const editorToken = await login(editor.username);

    const denied = await request(app.getHttpServer())
      .patch(`/sys-roles/${targetRole.roleId}`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ dataScope: 1 });
    expect(denied.status).toBe(403);

    const deptIdsRejected = await request(app.getHttpServer())
      .patch(`/sys-roles/${targetRole.roleId}`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ deptIds: ["1"] });
    expect(deptIdsRejected.status).toBe(400);

    const editAndGrant = await createRoleWithPermissions(
      `itest_rev_scope_grant_${ts}`,
      ["system:role:edit", "system:role:grant"],
    );
    const granter = await createUser({
      username: `itest_rev_scope_granter_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: granter.userId, roleId: editAndGrant.roleId },
    });
    await clearUserCaches(granter.userId);
    const granterToken = await login(granter.username);

    const allowed = await request(app.getHttpServer())
      .patch(`/sys-roles/${targetRole.roleId}`)
      .set("Authorization", `Bearer ${granterToken}`)
      .send({ dataScope: 1 });
    expect(allowed.status).toBe(200);
  });

  it("非超管不能把用户部门置空", async () => {
    const role = await createRoleWithPermissions(
      `itest_rev_user_editor_${ts}`,
      ["system:user:edit"],
    );
    const operator = await createUser({
      username: `itest_rev_user_editor_op_${ts}`,
    });
    await prisma.sysUserRole.create({
      data: { userId: operator.userId, roleId: role.roleId },
    });
    const dept = await prisma.sysDept.create({
      data: {
        deptName: `itest_rev_user_dept_${ts}`,
        parentId: BigInt(0),
        ancestors: "0",
      },
    });
    const target = await createUser({
      username: `itest_rev_user_target_${ts}`,
      deptId: dept.deptId,
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const response = await request(app.getHttpServer())
      .patch(`/sys-users/${target.userId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ deptId: null });

    expect(response.status).toBe(403);
  });

  it("小写 bearer 登出应立即吊销 Access Token", async () => {
    const user = await createUser({
      username: `itest_rev_logout_${ts}`,
    });
    const token = await login(user.username);

    const logout = await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Authorization", `bearer ${token}`);
    expect(logout.status).toBe(200);

    const me = await request(app.getHttpServer())
      .get("/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(401);
  });

  it("无 Access Token 时凭 Refresh Cookie 仍可登出并撤销会话", async () => {
    const user = await createUser({
      username: `itest_rev_public_logout_${ts}`,
    });
    const loginResponse = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username: user.username, password: PASSWORD });
    expect(loginResponse.status).toBe(200);

    const setCookie = loginResponse.headers["set-cookie"] as unknown as
      string[] | undefined;
    expect(setCookie).toBeDefined();
    const cookieHeader = (setCookie ?? [])
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    const csrfCookie = (setCookie ?? []).find((cookie) =>
      cookie.startsWith("csrf_token="),
    );
    expect(csrfCookie).toBeDefined();
    const csrfToken = csrfCookie!.split(";")[0]?.split("=")[1] ?? "";

    const logout = await request(app.getHttpServer())
      .post("/auth/logout")
      // 刻意不带 X-CSRF-Token：登出是 @Public 且不做 CSRF double-submit
      // 校验（伪造登出只能让受害者掉线，无越权收益）。
      // 该预期写在 docs/architecture/api-endpoints.md §1.4。
      .set("Cookie", cookieHeader);
    expect(logout.status).toBe(200);

    const refresh = await request(app.getHttpServer())
      .post("/auth/refresh")
      .set("Cookie", cookieHeader)
      .set("X-CSRF-Token", csrfToken);
    expect(refresh.status).toBe(401);
  });

  it("已登出的旧 Access Token 不能撤销重新登录后的当前会话", async () => {
    const user = await createUser({
      username: `itest_rev_stale_at_${ts}`,
    });
    const firstLogin = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username: user.username, password: PASSWORD });
    expect(firstLogin.status).toBe(200);
    const oldToken = firstLogin.body.data.accessToken as string;

    const firstLogout = await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Authorization", `Bearer ${oldToken}`);
    expect(firstLogout.status).toBe(200);

    const secondLogin = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username: user.username, password: PASSWORD });
    expect(secondLogin.status).toBe(200);
    const currentToken = secondLogin.body.data.accessToken as string;
    const setCookie = secondLogin.headers["set-cookie"] as unknown as
      string[] | undefined;
    expect(setCookie).toBeDefined();
    const cookieHeader = (setCookie ?? [])
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    const csrfCookie = (setCookie ?? []).find((cookie) =>
      cookie.startsWith("csrf_token="),
    );
    expect(csrfCookie).toBeDefined();
    const csrfToken = csrfCookie!.split(";")[0]?.split("=")[1] ?? "";

    // 已登出的旧 AT 仍可验签，但不能再作为公开登出的兜底凭据撤销当前会话
    const staleLogout = await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Authorization", `Bearer ${oldToken}`);
    expect(staleLogout.status).toBe(200);

    const me = await request(app.getHttpServer())
      .get("/auth/me")
      .set("Authorization", `Bearer ${currentToken}`);
    expect(me.status).toBe(200);

    const refresh = await request(app.getHttpServer())
      .post("/auth/refresh")
      .set("Cookie", cookieHeader)
      .set("X-CSRF-Token", csrfToken);
    expect(refresh.status).toBe(200);
  });

  it("parentId 超出 int8 应返回 400 而不是 500", async () => {
    const admin = await createUser({
      username: `itest_rev_bigint_admin_${ts}`,
      isAdmin: true,
    });
    const token = await login(admin.username);
    const huge = "99999999999999999999";

    const menu = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({ menuName: `itest_rev_bigint_menu_${ts}`, parentId: huge });
    expect(menu.status).toBe(400);

    const dept = await request(app.getHttpServer())
      .post("/sys-depts")
      .set("Authorization", `Bearer ${token}`)
      .send({ deptName: `itest_rev_bigint_dept_${ts}`, parentId: huge });
    expect(dept.status).toBe(400);
  });

  it("按钮或停用菜单不能作为父节点", async () => {
    const admin = await createUser({
      username: `itest_rev_parent_admin_${ts}`,
      isAdmin: true,
    });
    const token = await login(admin.username);
    const button = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_button_${ts}`,
        menuType: 2,
        orderNum: 1,
        parentId: BigInt(0),
        status: 1,
      },
    });
    const disabled = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_disabled_${ts}`,
        menuType: 0,
        orderNum: 1,
        parentId: BigInt(0),
        status: 0,
      },
    });

    const underButton = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({
        menuName: `itest_rev_under_button_${ts}`,
        menuType: 1,
        parentId: String(button.menuId),
      });
    expect(underButton.status).toBe(400);

    const underDisabled = await request(app.getHttpServer())
      .post("/sys-menus")
      .set("Authorization", `Bearer ${token}`)
      .send({
        menuName: `itest_rev_under_disabled_${ts}`,
        menuType: 1,
        parentId: String(disabled.menuId),
      });
    expect(underDisabled.status).toBe(400);

    const moveUnderButton = await request(app.getHttpServer())
      .patch(`/sys-menus/${disabled.menuId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ parentId: String(button.menuId) });
    expect(moveUnderButton.status).toBe(400);

  });

  it("parentId 为 null 应返回 400 而不是 500", async () => {
    const admin = await createUser({
      username: `itest_rev_menu_null_${ts}`,
      isAdmin: true,
    });
    const token = await login(admin.username);
    const menu = await prisma.sysMenu.create({
      data: {
        menuName: `itest_rev_menu_null_target_${ts}`,
        menuType: 0,
        orderNum: 1,
        parentId: BigInt(0),
        status: 1,
      },
    });

    const response = await request(app.getHttpServer())
      .patch(`/sys-menus/${menu.menuId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ parentId: null });

    expect(response.status).toBe(400);
  });

  it("非超管角色选项仅返回其可授予的启用角色", async () => {
    const operator = await createUser({
      username: `itest_rev_options_${ts}`,
    });
    const ownRole = await createRoleWithPermissions(
      `itest_rev_own_${ts}`,
      ["system:user:add"],
    );
    const otherRole = await createRoleWithPermissions(
      `itest_rev_other_${ts}`,
      [],
    );
    const disabledOwnRole = await prisma.sysRole.create({
      data: {
        roleName: `itest_rev_disabled_${ts}`.slice(0, 32),
        roleKey: `itest_rev_disabled_${ts}`,
        roleSort: 99,
        dataScope: 1,
        status: 0,
      },
    });
    const systemRole = await prisma.sysRole.create({
      data: {
        roleName: `itest_rev_system_${ts}`.slice(0, 32),
        roleKey: `itest_rev_system_${ts}`,
        roleSort: 100,
        dataScope: 1,
        status: 1,
        isSystem: true,
      },
    });
    await prisma.sysUserRole.createMany({
      data: [
        { userId: operator.userId, roleId: ownRole.roleId },
        { userId: operator.userId, roleId: disabledOwnRole.roleId },
      ],
    });
    await clearUserCaches(operator.userId);
    const token = await login(operator.username);

    const response = await request(app.getHttpServer())
      .get("/sys-roles/options")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    const returnedIds = (
      response.body.data as Array<{ roleId: string }>
    ).map((role) => String(role.roleId));
    expect(returnedIds).toContain(String(ownRole.roleId));
    expect(returnedIds).not.toContain(String(otherRole.roleId));
    expect(returnedIds).not.toContain(String(disabledOwnRole.roleId));
    expect(returnedIds).not.toContain(String(systemRole.roleId));
  });
});
