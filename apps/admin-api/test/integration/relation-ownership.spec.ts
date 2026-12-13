/**
 * @file 关联表属主集成测试
 *
 * 验证删除部门/角色/用户时，关联表清理仍然完整：
 * - sysRoleDept 由 role 域清理，并在删除部门响应中返回受影响角色
 * - sysRoleMenu / sysRoleDept 在删除角色时清理
 * - sysUserRole 在单条/批量删除用户时清理
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

describe("关联表属主集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const prefix = `itest_rel_${Date.now()}`;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
  });

  afterAll(async () => {
    // 每一步独立兜底：单条清理失败不能让后续清理（尤其 app.close）被跳过
    const steps: Array<() => Promise<unknown>> = [
      () =>
        prisma.$executeRawUnsafe(
          `DELETE FROM sys_user_role ur
            USING sys_user u
            WHERE ur.user_id = u.user_id AND u.username LIKE $1`,
          `${prefix}%`,
        ),
      () =>
        prisma.$executeRawUnsafe(
          `DELETE FROM sys_role_menu rm
            USING sys_role r
            WHERE rm.role_id = r.role_id AND r.role_key LIKE $1`,
          `${prefix}%`,
        ),
      () =>
        prisma.$executeRawUnsafe(
          `DELETE FROM sys_role_dept rd
            USING sys_role r
            WHERE rd.role_id = r.role_id AND r.role_key LIKE $1`,
          `${prefix}%`,
        ),
      () =>
        prisma.sysUser.updateMany({
          where: { username: { startsWith: prefix } },
          data: { deletedAt: new Date() },
        }),
      () =>
        prisma.sysRole.updateMany({
          where: { roleKey: { startsWith: prefix } },
          data: { deletedAt: new Date() },
        }),
      () =>
        prisma.sysDept.updateMany({
          where: { deptName: { startsWith: prefix } },
          data: { deletedAt: new Date() },
        }),
      () =>
        prisma.sysMenu.updateMany({
          where: { menuName: { startsWith: prefix } },
          data: { deletedAt: new Date() },
        }),
    ];
    const errors: unknown[] = [];
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
        console.warn(
          `[relation-ownership] 清理失败：${(error as Error).message}`,
        );
      }
    }
    await app?.close();
    if (errors.length > 0) {
      throw new AggregateError(errors, "关联表测试数据清理失败");
    }
  });

  /** 创建测试用户；空库自增为 1 时跳过，避免撞上 MockJwtGuard 的当前用户 */
  async function createUser(suffix: string) {
    let user = await prisma.sysUser.create({
      data: {
        username: `${prefix}_${suffix}`,
        nickname: `关联表用户${suffix}`,
        password: "h",
        status: 1,
      },
    });
    if (String(user.userId) === "1") {
      user = await prisma.sysUser.create({
        data: {
          username: `${prefix}_${suffix}_alt`,
          nickname: `关联表用户${suffix}alt`,
          password: "h",
          status: 1,
        },
      });
    }
    return user;
  }

  it("删除部门应清理 sysRoleDept 并返回受影响角色", async () => {
    const dept = await prisma.sysDept.create({
      data: {
        deptName: `${prefix}_dept`,
        parentId: BigInt(0),
        ancestors: "0",
        status: 1,
      },
    });
    const role = await prisma.sysRole.create({
      data: {
        roleName: `${prefix}_role`,
        roleKey: `${prefix}_role`,
        roleSort: 1,
        dataScope: 2,
        status: 1,
      },
    });
    // 已软删角色不应出现在 affectedRoleNames，但关联行仍要清理
    const deletedRole = await prisma.sysRole.create({
      data: {
        roleName: `${prefix}_dr`,
        roleKey: `${prefix}_deleted_role`,
        roleSort: 1,
        dataScope: 2,
        status: 1,
        deletedAt: new Date(),
      },
    });
    await prisma.sysRoleDept.createMany({
      data: [
        { roleId: role.roleId, deptId: dept.deptId },
        { roleId: deletedRole.roleId, deptId: dept.deptId },
      ],
    });

    const response = await request(app.getHttpServer()).delete(
      `/sys-depts/${dept.deptId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.affectedRoleCount).toBe(1);
    expect(response.body.data.affectedRoleNames).toEqual([role.roleName]);
    await expect(
      prisma.sysRoleDept.count({ where: { deptId: dept.deptId } }),
    ).resolves.toBe(0);
  });

  it("删除角色应清理 sysRoleMenu 与 sysRoleDept", async () => {
    const dept = await prisma.sysDept.create({
      data: {
        deptName: `${prefix}_role_dept`,
        parentId: BigInt(0),
        ancestors: "0",
        status: 1,
      },
    });
    const menu = await prisma.sysMenu.create({
      data: { menuName: `${prefix}_menu`, status: 1 },
    });
    const role = await prisma.sysRole.create({
      data: {
        roleName: `${prefix}_role2`,
        roleKey: `${prefix}_role2`,
        roleSort: 1,
        dataScope: 2,
        status: 1,
      },
    });
    await prisma.sysRoleMenu.create({
      data: { roleId: role.roleId, menuId: menu.menuId },
    });
    await prisma.sysRoleDept.create({
      data: { roleId: role.roleId, deptId: dept.deptId },
    });

    const response = await request(app.getHttpServer()).delete(
      `/sys-roles/${role.roleId}`,
    );

    expect(response.status).toBe(200);
    await expect(
      prisma.sysRoleMenu.count({ where: { roleId: role.roleId } }),
    ).resolves.toBe(0);
    await expect(
      prisma.sysRoleDept.count({ where: { roleId: role.roleId } }),
    ).resolves.toBe(0);
  });

  it("删除用户应清理 sysUserRole", async () => {
    const role = await prisma.sysRole.create({
      data: {
        roleName: `${prefix}_role3`,
        roleKey: `${prefix}_role3`,
        roleSort: 1,
        dataScope: 5,
        status: 1,
      },
    });
    const user = await createUser("user");
    await prisma.sysUserRole.create({
      data: { userId: user.userId, roleId: role.roleId },
    });

    const response = await request(app.getHttpServer()).delete(
      `/sys-users/${user.userId}`,
    );

    expect(response.status).toBe(200);
    await expect(
      prisma.sysUserRole.count({ where: { userId: user.userId } }),
    ).resolves.toBe(0);
  });

  it("批量删除用户应清理 sysUserRole", async () => {
    const role = await prisma.sysRole.create({
      data: {
        roleName: `${prefix}_role4`,
        roleKey: `${prefix}_role4`,
        roleSort: 1,
        dataScope: 5,
        status: 1,
      },
    });
    const first = await createUser("batch1");
    const second = await createUser("batch2");
    await prisma.sysUserRole.createMany({
      data: [
        { userId: first.userId, roleId: role.roleId },
        { userId: second.userId, roleId: role.roleId },
      ],
    });

    const response = await request(app.getHttpServer())
      .delete("/sys-users/batch")
      .send({ ids: [String(first.userId), String(second.userId)] });

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ count: 2 });
    await expect(
      prisma.sysUserRole.count({
        where: { userId: { in: [first.userId, second.userId] } },
      }),
    ).resolves.toBe(0);
  });
});
