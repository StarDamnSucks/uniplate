/**
 * @file 登录日志数据范围大数据量回归测试（#412）
 *
 * 验证部门范围不再把全员用户名拼进 IN 列表：
 * - 部门 5000 人时列表/计数查询参数个数有界；
 * - 部门内用户可见、部门外用户不可见；
 * - 查询计划命中 user_id 复合索引，不对登录日志全表扫描。
 */
import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import { PrismaService, type CurrentUser } from "@uniplate/server-core";
import { LogRetentionService, SysLogService } from "@uniplate/system-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

describe("登录日志数据范围（5000 人部门）", () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const usernamePrefix = `itest_scope412_${suffix}`;
  const DEPARTMENT_USERS = 5000;
  // 显式使用高位主键：5000 个用户不能推进全局自增序列，否则后续依赖
  // 固定 fixture 主键（1001+）的集成测试会撞主键。
  const idBase =
    5_000_000_000_000_000n +
    BigInt(Math.floor(Math.random() * 1_000_000_000)) * 100_000n;
  const loginIdBase = idBase + 100_000n;

  let app: INestApplication;
  let prisma: PrismaService;
  let logService: SysLogService;
  let deptAId: bigint | undefined;
  let deptBId: bigint | undefined;
  let roleId: bigint | undefined;
  let currentUser: CurrentUser;
  let inScopeUsernames: Set<string>;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
    logService = app.get(SysLogService);

    const deptA = await prisma.sysDept.create({
      data: {
        deptId: idBase + 1n,
        deptName: `scope412_a_${suffix}`,
        ancestors: "0",
        orderNum: 1,
        status: 1,
      },
    });
    const deptB = await prisma.sysDept.create({
      data: {
        deptId: idBase + 2n,
        deptName: `scope412_b_${suffix}`,
        ancestors: "0",
        orderNum: 2,
        status: 1,
      },
    });
    deptAId = deptA.deptId;
    deptBId = deptB.deptId;

    const consumer = await prisma.sysUser.create({
      data: {
        userId: idBase + 100n,
        username: `${usernamePrefix}_consumer`,
        nickname: "scope412_consumer",
        password: "",
        deptId: deptA.deptId,
        status: 1,
      },
    });
    inScopeUsernames = new Set([
      `${usernamePrefix}_consumer`,
      ...Array.from(
        { length: DEPARTMENT_USERS - 1 },
        (_, index) => `${usernamePrefix}_u${index}`,
      ),
    ]);
    await prisma.sysUser.createMany({
      data: Array.from({ length: DEPARTMENT_USERS - 1 }, (_, index) => ({
        userId: idBase + 1000n + BigInt(index),
        username: `${usernamePrefix}_u${index}`,
        nickname: `scope412_u${index}`,
        password: "",
        deptId: deptA.deptId,
        status: 1,
      })),
    });

    const role = await prisma.sysRole.create({
      data: {
        roleId: idBase + 10n,
        roleName: `scope412_${suffix}`.slice(0, 32),
        roleKey: `scope412_${suffix}`.slice(0, 64),
        roleSort: 1,
        dataScope: 3,
        status: 1,
      },
    });
    roleId = role.roleId;
    await prisma.sysUserRole.create({
      data: { userId: consumer.userId, roleId: role.roleId },
    });
    currentUser = {
      id: String(consumer.userId),
      username: consumer.username,
      nickname: "scope412_consumer",
      userType: "user",
      isAdmin: false,
      deptId: String(deptA.deptId),
      roleIds: [String(role.roleId)],
      status: 1,
    };

    // 直接 createMany 不传 userId，验证数据库关联兜底覆盖所有写入方。
    const baseTime = Date.now();
    await prisma.sysLoginInfo.createMany({
      data: [...inScopeUsernames].map((username, index) => ({
        infoId: loginIdBase + BigInt(index),
        username,
        ipAddress: "127.0.0.1",
        status: 1,
        msg: "",
        loginTime: new Date(baseTime - index * 1000),
      })),
    });
    const outsider = await prisma.sysUser.create({
      data: {
        userId: idBase + 7000n,
        username: `${usernamePrefix}_outsider`,
        nickname: "scope412_outsider",
        password: "",
        deptId: deptB.deptId,
        status: 1,
      },
    });
    await prisma.sysUser.create({
      data: {
        userId: idBase + 7001n,
        username: `${usernamePrefix}_outsider2`,
        nickname: "scope412_outsider2",
        password: "",
        deptId: deptB.deptId,
        status: 1,
      },
    });
    await prisma.sysLoginInfo.create({
      data: {
        infoId: loginIdBase + 6000n,
        username: outsider.username,
        ipAddress: "127.0.0.1",
        status: 1,
        msg: "",
        loginTime: new Date(baseTime + 1000),
      },
    });

    await prisma.$executeRawUnsafe("ANALYZE sys_login_info");
    await prisma.$executeRawUnsafe("ANALYZE sys_user");
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.sysLoginInfo.deleteMany({
        where: { username: { startsWith: usernamePrefix } },
      });
      await prisma.sysLoginInfoArchive.deleteMany({
        where: { username: { startsWith: usernamePrefix } },
      });
      if (roleId !== undefined) {
        await prisma.sysUserRole.deleteMany({ where: { roleId } });
        await prisma.sysRole.updateMany({
          where: { roleId },
          data: { deletedAt: new Date() },
        });
      }
      await prisma.sysUser.updateMany({
        where: { username: { startsWith: usernamePrefix } },
        data: { deletedAt: new Date() },
      });
      if (deptAId !== undefined && deptBId !== undefined) {
        await prisma.sysDept.updateMany({
          where: { deptId: { in: [deptAId, deptBId] } },
          data: { deletedAt: new Date() },
        });
      }
    }
    await app?.close();
  });

  it("5000 人部门下查询参数有界且只返回范围内日志", async () => {
    const queryEvents: Array<{ query: string; params: string }> = [];
    let recording = false;
    (
      prisma as unknown as {
        $on: (
          event: "query",
          listener: (event: { query: string; params: string }) => void,
        ) => void;
      }
    ).$on("query", (event) => {
      if (recording) queryEvents.push(event);
    });

    recording = true;
    const page = await logService.getLoginLogs(
      { pageNum: 1, pageSize: 100 },
      currentUser,
    );
    recording = false;

    expect(page.total).toBe(DEPARTMENT_USERS);
    expect(page.rows).toHaveLength(100);
    expect(page.rows.every((row) => inScopeUsernames.has(row.username))).toBe(
      true,
    );

    const loginQueries = queryEvents.filter((event) =>
      /(?:FROM|JOIN) "public"\."sys_login_info"/.test(event.query),
    );
    expect(loginQueries.length).toBeGreaterThanOrEqual(2);
    for (const event of loginQueries) {
      const params = JSON.parse(event.params) as unknown[];
      // 查询只绑定部门 ID、分页等少量参数，不随部门人数增长
      expect(params.length).toBeLessThanOrEqual(8);
      expect(event.query).not.toMatch(/username"\s+IN\s*\(/i);
    }
  });

  it("查询计划应走登录日志索引，且用户时间复合索引可用", async () => {
    const planRows = await prisma.$queryRawUnsafe<
      Array<{ "QUERY PLAN": string }>
    >(
      `EXPLAIN (FORMAT TEXT)
       SELECT l.info_id
       FROM sys_login_info l
       LEFT JOIN sys_user u ON u.user_id = l.user_id
       WHERE u.dept_id IN ($1)
         AND u.deleted_at IS NULL
         AND u.user_id IS NOT NULL
       ORDER BY login_time DESC, info_id DESC
       LIMIT 100`,
      deptAId,
    );
    const plan = planRows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(plan).not.toMatch(/Seq Scan on sys_login_info\b/);
    expect(plan).toMatch(
      /Index(?: Only)? Scan using sys_login_info_\w+ on sys_login_info/,
    );

    const countPlanRows = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      return tx.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
        `EXPLAIN (FORMAT TEXT)
         SELECT count(*)
         FROM sys_login_info
         WHERE user_id IN (
           SELECT user_id FROM sys_user
           WHERE dept_id = $1 AND deleted_at IS NULL
         )`,
        deptAId,
      );
    });
    const countPlan = countPlanRows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(countPlan).toContain("sys_login_info_user_time_id_idx");
  });

  it("按部门范围归档登录日志时只处理范围内用户并保留用户关联", async () => {
    const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const inUsername = `${usernamePrefix}_consumer`;
    const outUsername = `${usernamePrefix}_outsider`;
    await prisma.sysLoginInfo.create({
      data: {
        infoId: loginIdBase + 6001n,
        username: inUsername,
        ipAddress: "127.0.0.1",
        status: 1,
        msg: "",
        loginTime: oldDate,
      },
    });
    await prisma.sysLoginInfo.create({
      data: {
        infoId: loginIdBase + 6002n,
        username: outUsername,
        ipAddress: "127.0.0.1",
        status: 1,
        msg: "",
        loginTime: oldDate,
      },
    });

    const retention = app.get(LogRetentionService);
    await retention.archiveBefore(
      new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      {
        domains: ["login"],
        scope: { login: { deptIds: [deptAId!] } },
      },
    );

    expect(
      await prisma.sysLoginInfo.count({
        where: { username: inUsername, loginTime: oldDate },
      }),
    ).toBe(0);
    expect(
      await prisma.sysLoginInfoArchive.count({
        where: { username: inUsername, loginTime: oldDate },
      }),
    ).toBe(1);
    expect(
      await prisma.sysLoginInfo.count({
        where: { username: outUsername, loginTime: oldDate },
      }),
    ).toBe(1);
    expect(
      await prisma.sysLoginInfoArchive.count({
        where: { username: outUsername, loginTime: oldDate },
      }),
    ).toBe(0);
    const archived = await prisma.sysLoginInfoArchive.findFirst({
      where: { username: inUsername, loginTime: oldDate },
      select: { userId: true },
    });
    expect(archived?.userId).not.toBeNull();
  });
});
