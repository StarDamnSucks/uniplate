/**
 * @file 鉴权缓存快照集成测试
 *
 * 用真实 Redis 验证 JwtStrategy / PermissionsGuard 合并后的 Lua 快照：
 * - 版本号与缓存值在同一脚本内读取，版本不一致时视为未命中；
 * - 用户状态版本递增后旧 Access Token 立即失效；
 * - 权限版本递增后立即重新查库，撤销的权限不再命中旧集合；
 * - 黑名单命中时直接拒绝，不再查库。
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import * as bcrypt from "bcryptjs";
import * as crypto from "crypto";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

const PASSWORD = "Snapshot12345";

describe("鉴权缓存快照（真实 Redis）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let userId: bigint;
  let roleId: bigint;
  let menuId: bigint;
  let createdMenu = false;
  let token: string;

  const userIdText = () => userId.toString();

  function getWithToken(path: string) {
    return request(app.getHttpServer())
      .get(path)
      .set("Authorization", `Bearer ${token}`);
  }

  beforeAll(async () => {
    app = await createIntegrationApp({
      modules: [ControllersModule],
      mockAuth: false,
      realPermissions: true,
    });
    ({ prisma, redis } = getTestServices(app));

    const role = await prisma.sysRole.create({
      data: {
        roleName: `快照测试角色_${Date.now()}`.slice(0, 32),
        roleKey: `itest_snapshot_${Date.now()}`,
        roleSort: 1,
        dataScope: 1,
        status: 1,
      },
    });
    roleId = role.roleId;

    // 权限标识全局唯一：复用已有菜单，避免重复创建触发唯一索引
    let menu = await prisma.sysMenu.findFirst({
      where: { permission: "system:user:list" },
    });
    if (!menu) {
      menu = await prisma.sysMenu.create({
        data: {
          menuName: "快照测试_用户列表",
          menuType: 2,
          orderNum: 0,
          parentId: BigInt(0),
          permission: "system:user:list",
          status: 1,
          metaInfo: "{}",
        },
      });
      createdMenu = true;
    }
    menuId = menu.menuId;
    await prisma.sysRoleMenu.create({
      data: { roleId, menuId },
    });

    const username = `itest_snapshot_${Date.now()}`;
    const user = await prisma.sysUser.create({
      data: {
        username,
        nickname: "快照测试",
        password: await bcrypt.hash(PASSWORD, 4),
        status: 1,
        isAdmin: false,
        mustChangePassword: false,
      },
    });
    userId = user.userId;
    await prisma.sysUserRole.create({
      data: { userId, roleId },
    });

    const login = await request(app.getHttpServer())
      .post("/auth/login")
      .send({ username, password: PASSWORD });
    expect(login.status).toBe(200);
    token = login.body.data.accessToken as string;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role_menu WHERE role_id = ${roleId.toString()}`,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user_role WHERE user_id = ${userId.toString()}`,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_user WHERE user_id = ${userId.toString()}`,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM sys_role WHERE role_id = ${roleId.toString()}`,
      );
      if (createdMenu) {
        await prisma.$executeRawUnsafe(
          `DELETE FROM sys_menu WHERE menu_id = ${menuId.toString()}`,
        );
      }
    }
    if (redis) {
      const id = userIdText();
      const blacklistKey = `auth:blacklist:${crypto
        .createHash("sha256")
        .update(token ?? "")
        .digest("hex")}`;
      await redis
        .getClient()
        .del(
          `perm:user:${id}`,
          `perm:ver:${id}`,
          `cache:user:status:${id}`,
          `cache:user:status:ver:${id}`,
          `cache:datascope:${id}`,
          blacklistKey,
        );
    }
    await app?.close();
  });

  it("权限版本递增后应重新查库并撤销已删除的授权", async () => {
    const client = redis.getClient();
    const id = userIdText();

    const first = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(first.status).toBe(200);

    // 合并后的快照脚本应已写入带版本标记的状态缓存与权限集合
    const rawStatus = await client.get(`cache:user:status:${id}`);
    expect(rawStatus).not.toBeNull();
    const statusVersion = (await client.get(`cache:user:status:ver:${id}`)) ?? "0";
    expect(JSON.parse(rawStatus!).v).toBe(statusVersion);
    const permVersion = (await client.get(`perm:ver:${id}`)) ?? "0";
    const globalVersion = (await client.get("perm:ver:global")) ?? "0";
    expect(await client.smembers(`perm:user:${id}`)).toEqual(
      expect.arrayContaining([
        "system:user:list",
        `__VER__${permVersion}`,
        `__GVER__${globalVersion}`,
      ]),
    );

    // 删除数据库授权但不递增版本：请求仍应命中旧集合
    await prisma.sysRoleMenu.deleteMany({ where: { roleId, menuId } });
    const cached = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(cached.status).toBe(200);

    // 版本递增后 Lua 快照返回未命中，重新查库得到 403
    await client.incr(`perm:ver:${id}`);
    const revoked = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(revoked.status).toBe(403);

    // 恢复授权并再次递增版本，供后续用例继续使用该 Token
    await prisma.sysRoleMenu.create({ data: { roleId, menuId } });
    await client.incr(`perm:ver:${id}`);
    const restored = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(restored.status).toBe(200);

    // 全局版本递增同样应使旧权限集合失效（clearAllPermissionCache 路径）
    const previousGlobal = await client.get("perm:ver:global");
    await prisma.sysRoleMenu.deleteMany({ where: { roleId, menuId } });
    await client.incr("perm:ver:global");
    const revokedGlobally = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(revokedGlobally.status).toBe(403);

    await prisma.sysRoleMenu.create({ data: { roleId, menuId } });
    await client.incr("perm:ver:global");
    const restoredGlobally = await getWithToken("/sys-users").query({
      pageNum: 1,
      pageSize: 10,
    });
    expect(restoredGlobally.status).toBe(200);
    if (previousGlobal === null) {
      await client.del("perm:ver:global");
    } else {
      await client.set("perm:ver:global", previousGlobal);
    }
  });

  it("用户状态版本递增后立即重新查库并拒绝失效 Token", async () => {
    const client = redis.getClient();
    const id = userIdText();

    const ok = await getWithToken("/auth/me");
    expect(ok.status).toBe(200);
    expect(await client.get(`cache:user:status:${id}`)).not.toBeNull();

    // 只递增版本号、不删除状态缓存：验证 Lua 读取的是版本比较结果而不是键是否存在
    await prisma.sysUser.update({
      where: { userId },
      data: { status: 0 },
    });
    await client.incr(`cache:user:status:ver:${id}`);
    const denied = await getWithToken("/auth/me");
    expect(denied.status).toBe(401);

    // 重新启用并递增版本后，同一 Token 恢复可用
    await prisma.sysUser.update({
      where: { userId },
      data: { status: 1 },
    });
    await client.incr(`cache:user:status:ver:${id}`);
    const reopened = await getWithToken("/auth/me");
    expect(reopened.status).toBe(200);
  });

  it("Access Token 黑名单命中时应立即拒绝", async () => {
    const client = redis.getClient();
    const blacklistKey = `auth:blacklist:${crypto
      .createHash("sha256")
      .update(token)
      .digest("hex")}`;

    await client.set(blacklistKey, "1", "EX", 60);
    const denied = await getWithToken("/auth/me");
    expect(denied.status).toBe(401);
    expect(denied.body.message).toBe("令牌已失效");

    await client.del(blacklistKey);
    const allowed = await getWithToken("/auth/me");
    expect(allowed.status).toBe(200);
  });
});
