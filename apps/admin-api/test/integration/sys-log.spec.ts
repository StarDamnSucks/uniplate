/**
 * @file 日志管理集成测试
 *
 * 日志表使用物理删除（非软删除）。日志控制器路径：
 * - GET /sys-logs/operations
 * - DELETE /sys-logs/operations/:id
 * - GET /sys-logs/logins
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { LogRetentionService } from "@uniplate/system-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

describe("日志管理集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let retention: LogRetentionService;
  const ts = Date.now();

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma, redis } = getTestServices(app));
    retention = new LogRetentionService(prisma, redis);
  });
  afterAll(async () => {
    await prisma.sysOperationLog.deleteMany({
      where: { username: { startsWith: "itest_lg_" } },
    });
    await prisma.sysLoginInfo.deleteMany({
      where: { username: { startsWith: "itest_lg_" } },
    });
    await prisma.sysOperationLogArchive.deleteMany({
      where: { username: { startsWith: "itest_lg_" } },
    });
    await prisma.sysLoginInfoArchive.deleteMany({
      where: { username: { startsWith: "itest_lg_" } },
    });
    await app?.close();
  });

  // ===================================================================
  // 操作日志
  // ===================================================================

  describe("操作日志", () => {
    beforeAll(async () => {
      for (const st of [1, 0]) {
        await prisma.sysOperationLog.create({
          data: {
            businessType: 1,
            requestMethod: 1,
            requestModule: "T",
            requestUrl: "/t",
            calledMethod: "T",
            operatorType: 1,
            username: `itest_lg_op_${ts}`,
            operatorIp: "127.0.0.1",
            status: st,
            operationTime: new Date(),
          },
        });
      }
    });

    it("GET /sys-logs/operations 分页", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({ pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveProperty("rows");
    });

    it("startTime 无时区应返回 400", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({ startTime: "2026-01-01T00:00:00" });
      expect(r.status).toBe(400);
    });

    it("startTime 带时区应正常查询", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({ startTime: "2026-01-01T00:00:00+08:00" });
      expect(r.status).toBe(200);
    });

    it("列表不返回大字段，详情返回完整字段", async () => {
      const log = await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_summary_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          operationParam: '{"big":"param"}',
          operationResult: '{"big":"result"}',
          errorStack: "stack",
          operationTime: new Date(),
        },
      });

      const list = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({
          username: `itest_lg_summary_${ts}`,
          pageNum: 1,
          pageSize: 10,
        });
      expect(list.status).toBe(200);
      const row = list.body.data.rows[0];
      expect(row.operationParam).toBeUndefined();
      expect(row.operationResult).toBeUndefined();
      expect(row.errorStack).toBeUndefined();

      const detail = await request(app.getHttpServer()).get(
        `/sys-logs/operations/${log.operationId}`,
      );
      expect(detail.body.data.operationParam).toBe('{"big":"param"}');
      expect(detail.body.data.operationResult).toBe('{"big":"result"}');
      expect(detail.body.data.errorStack).toBe("stack");
    });

    it("操作日志详情不存在返回 404", async () => {
      const r = await request(app.getHttpServer()).get(
        "/sys-logs/operations/99999999",
      );
      expect(r.status).toBe(404);
      // 日志域用领域码而不是通用 404：ERROR_CODES.LOG_NOT_FOUND (16001)
      expect(r.body.code).toBe(16001);
    });

    it("按用户名搜索", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({ username: `itest_lg_op_${ts}`, pageNum: 1, pageSize: 10 });
      expect(r.body.data.total).toBeGreaterThanOrEqual(2);
    });

    it("物理删除后不存在", async () => {
      const log = await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_del_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          // 单删只允许保留期外的日志
          operationTime: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      });
      const r = await request(app.getHttpServer()).delete(
        `/sys-logs/operations/${log.operationId}`,
      );
      expect(r.status).toBe(200);
      const f = await prisma.sysOperationLog.findUnique({
        where: { operationId: log.operationId },
      });
      expect(f).toBeNull();
    });

    it("拒绝物理删除保留期内的操作日志", async () => {
      const log = await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_del_fresh_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          operationTime: new Date(),
        },
      });
      const r = await request(app.getHttpServer()).delete(
        `/sys-logs/operations/${log.operationId}`,
      );
      expect(r.status).toBe(400);
      const f = await prisma.sysOperationLog.findUnique({
        where: { operationId: log.operationId },
      });
      expect(f).not.toBeNull();
    });
  });

  // ===================================================================
  // 登录日志
  // ===================================================================

  describe("登录日志", () => {
    beforeAll(async () => {
      // 创建登录成功和失败的记录
      for (const st of [1, 0]) {
        await prisma.sysLoginInfo.create({
          data: {
            username: `itest_lg_login_${ts}`,
            ipAddress: "192.168.1.1",
            loginLocation: "内网IP",
            browser: "Chrome",
            operationSystem: "macOS",
            status: st,
            msg: st === 1 ? "登录成功" : "密码错误",
            loginTime: new Date(),
          },
        });
      }
    });

    it("GET /sys-logs/logins 分页", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveProperty("rows");
    });

    it("按用户名搜索登录日志", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ username: `itest_lg_login_${ts}`, pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data.total).toBeGreaterThanOrEqual(2);
    });

    it("按状态筛选登录日志（status=1 成功）", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ status: 1, pageNum: 1, pageSize: 50 });
      expect(r.status).toBe(200);
      // 先断言非空：筛选条件整体失效时返回空数组也会让循环恒真
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      for (const row of r.body.data.rows) {
        expect(row.status).toBe(1);
      }
    });

    it("列表掩码 IP，敏感字段接口返回完整值", async () => {
      const log = await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_reveal_${ts}`,
          ipAddress: "203.0.113.9",
          status: 1,
          msg: "test reveal",
          loginTime: new Date(),
        },
      });

      const list = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ username: log.username, pageNum: 1, pageSize: 10 });
      const row = list.body.data.rows.find(
        (item: { infoId: string }) => item.infoId === String(log.infoId),
      );
      expect(row.ipAddress).toBe("203.0.*.*");

      const reveal = await request(app.getHttpServer()).get(
        `/sys-logs/logins/${log.infoId}/sensitive`,
      );
      expect(reveal.status).toBe(200);
      expect(reveal.body.data.fields).toEqual({ ipAddress: "203.0.113.9" });
    });

    it("DELETE /sys-logs/logins/:id 物理删除登录日志", async () => {
      const log = await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_login_del_${ts}`,
          ipAddress: "10.0.0.1",
          status: 1,
          msg: "test",
          loginTime: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      });
      const r = await request(app.getHttpServer()).delete(
        `/sys-logs/logins/${log.infoId}`,
      );
      expect(r.status).toBe(200);
      const f = await prisma.sysLoginInfo.findUnique({
        where: { infoId: log.infoId },
      });
      expect(f).toBeNull();
    });

    it("拒绝物理删除保留期内的登录日志", async () => {
      const log = await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_login_del_fresh_${ts}`,
          ipAddress: "10.0.0.2",
          status: 1,
          msg: "test",
          loginTime: new Date(),
        },
      });
      const r = await request(app.getHttpServer()).delete(
        `/sys-logs/logins/${log.infoId}`,
      );
      expect(r.status).toBe(400);
      const f = await prisma.sysLoginInfo.findUnique({
        where: { infoId: log.infoId },
      });
      expect(f).not.toBeNull();
    });
  });

  // ===================================================================
  // 批量删除
  // ===================================================================

  describe("批量清除", () => {
    /** 轮询后台清理任务直到完成或失败 */
    async function waitForCleanupTask(taskId: string) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const r = await request(app.getHttpServer()).get(
          `/sys-logs/cleanup-tasks/${taskId}`,
        );
        expect(r.status).toBe(200);
        const task = r.body.data;
        if (task.status === "completed" || task.status === "failed") {
          return task;
        }
        if (Date.now() > deadline) {
          throw new Error(`等待日志清理任务 ${taskId} 超时：${task.status}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    it("DELETE /sys-logs/operations/batch 受理 202 并在后台按日期批量清除", async () => {
      // 创建测试日志
      const log = await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t_batch",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_batch_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          operationTime: new Date("2020-01-01"),
        },
      });
      // 按日期批量清除（query param: beforeDate）；至少保留 7 天
      const r = await request(app.getHttpServer())
        .delete("/sys-logs/operations/batch")
        .query({
          beforeDate: new Date(
            Date.now() - 30 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        });
      expect(r.status).toBe(202);
      expect(r.body.data.taskId).toEqual(expect.any(String));

      const task = await waitForCleanupTask(r.body.data.taskId);
      expect(task).toMatchObject({
        taskId: r.body.data.taskId,
        domain: "operation",
        status: "completed",
        error: null,
      });
      expect(task.deleted).toBeGreaterThanOrEqual(1);

      const deleted = await prisma.sysOperationLog.findUnique({
        where: { operationId: log.operationId },
      });
      expect(deleted).toBeNull();
    });

    it("DELETE /sys-logs/logins/batch 受理 202 并在后台按日期批量清除", async () => {
      const log = await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_batch_login_${ts}`,
          ipAddress: "127.0.0.1",
          status: 1,
          msg: "test batch",
          loginTime: new Date("2020-01-01"),
        },
      });
      const r = await request(app.getHttpServer())
        .delete("/sys-logs/logins/batch")
        .query({
          beforeDate: new Date(
            Date.now() - 30 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        });
      expect(r.status).toBe(202);
      expect(r.body.data.taskId).toEqual(expect.any(String));

      const task = await waitForCleanupTask(r.body.data.taskId);
      expect(task).toMatchObject({
        taskId: r.body.data.taskId,
        domain: "login",
        status: "completed",
        error: null,
      });
      expect(task.deleted).toBeGreaterThanOrEqual(1);

      const deleted = await prisma.sysLoginInfo.findUnique({
        where: { infoId: log.infoId },
      });
      expect(deleted).toBeNull();
    });

    it("查询不存在或已过期的清理任务应返回 404", async () => {
      const r = await request(app.getHttpServer()).get(
        "/sys-logs/cleanup-tasks/not-a-real-task",
      );
      expect(r.status).toBe(404);
      expect(r.body.data).toBeNull();
    });

    it("截止时间在保留期内应返回 400", async () => {
      const r = await request(app.getHttpServer())
        .delete("/sys-logs/operations/batch")
        .query({ beforeDate: new Date().toISOString() });
      expect(r.status).toBe(400);
    });

    it("date-only 参数应返回 400，避免 UTC 零点误删", async () => {
      const r = await request(app.getHttpServer())
        .delete("/sys-logs/operations/batch")
        .query({ beforeDate: "2026-01-01" });
      expect(r.status).toBe(400);
    });
  });

  // ===================================================================
  // 日志归档
  // ===================================================================

  describe("日志归档", () => {
    beforeAll(async () => {
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_old_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          operationParam: '{"x":1}',
          operationResult: '{"archived":true}',
          errorStack: "itest-archive-stack",
          operationTime: oldDate,
        },
      });
      await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: `itest_lg_new_${ts}`,
          operatorIp: "127.0.0.1",
          status: 1,
          operationTime: new Date(),
        },
      });
      await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_old_login_${ts}`,
          ipAddress: "203.0.113.9",
          status: 1,
          loginTime: oldDate,
        },
      });
      await prisma.sysLoginInfo.create({
        data: {
          username: `itest_lg_new_login_${ts}`,
          ipAddress: "198.51.100.7",
          status: 1,
          loginTime: new Date(),
        },
      });
    });

    it("应把过期日志搬入归档表并保留近期日志", async () => {
      await retention.cleanup(30);

      const archivedOps = await prisma.sysOperationLogArchive.count({
        where: { username: `itest_lg_old_${ts}` },
      });
      const liveOps = await prisma.sysOperationLog.count({
        where: { username: `itest_lg_old_${ts}` },
      });
      const recentOps = await prisma.sysOperationLog.count({
        where: { username: `itest_lg_new_${ts}` },
      });
      const archivedLogins = await prisma.sysLoginInfoArchive.count({
        where: { username: `itest_lg_old_login_${ts}` },
      });
      const liveLogins = await prisma.sysLoginInfo.count({
        where: { username: `itest_lg_old_login_${ts}` },
      });
      const recentLogins = await prisma.sysLoginInfo.count({
        where: { username: `itest_lg_new_login_${ts}` },
      });

      expect(archivedOps).toBe(1);
      expect(liveOps).toBe(0);
      expect(recentOps).toBe(1);
      expect(archivedLogins).toBe(1);
      expect(liveLogins).toBe(0);
      expect(recentLogins).toBe(1);

      const archivedOp = await prisma.sysOperationLogArchive.findFirst({
        where: { username: `itest_lg_old_${ts}` },
      });
      expect(archivedOp?.operationParam).toBe('{"x":1}');
      expect(archivedOp?.operationResult).toBe('{"archived":true}');
      expect(archivedOp?.errorStack).toBe("itest-archive-stack");

      const archivedLogin = await prisma.sysLoginInfoArchive.findFirst({
        where: { username: `itest_lg_old_login_${ts}` },
      });
      expect(archivedLogin?.ipAddress).toBe("203.0.113.9");
    });

    it("重复执行不应产生重复归档", async () => {
      await retention.cleanup(30);

      const archivedOps = await prisma.sysOperationLogArchive.count({
        where: { username: `itest_lg_old_${ts}` },
      });
      expect(archivedOps).toBe(1);
    });

    it("按数据范围归档时只处理范围内的日志", async () => {
      const scopeUserId = 4_000_000n + (BigInt(ts) % 1_000_000n);
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const inScope = `itest_lg_scope_in_${ts}`;
      const outScope = `itest_lg_scope_out_${ts}`;
      const base = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        requestUrl: "/scope",
        calledMethod: "T",
        operatorType: 1,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      await prisma.sysOperationLog.create({
        data: { ...base, username: inScope, userId: scopeUserId },
      });
      await prisma.sysOperationLog.create({
        data: { ...base, username: outScope, userId: scopeUserId + 1n },
      });

      await retention.archiveBefore(
        new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        {
          domains: ["operation"],
          scope: { operation: { userId: scopeUserId } },
        },
      );

      // 范围内的日志已归档并删除
      expect(
        await prisma.sysOperationLog.count({ where: { username: inScope } }),
      ).toBe(0);
      expect(
        await prisma.sysOperationLogArchive.count({
          where: { username: inScope },
        }),
      ).toBe(1);
      // 范围外的日志既不能被归档，也不能被删除
      expect(
        await prisma.sysOperationLog.count({ where: { username: outScope } }),
      ).toBe(1);
      expect(
        await prisma.sysOperationLogArchive.count({
          where: { username: outScope },
        }),
      ).toBe(0);
    });

    it("清理归档表时应按 archived_at 删除过期行并保留未过期行", async () => {
      const username = `itest_lg_purge_${ts}`;
      const oldArchived = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const oldOpId = 9_000_000n + (BigInt(ts) % 1_000_000n);
      const newOpId = oldOpId + 1n;
      const oldLoginId = oldOpId + 2n;

      await prisma.sysOperationLogArchive.create({
        data: {
          operationId: oldOpId,
          username,
          operationTime: oldArchived,
          archivedAt: oldArchived,
        },
      });
      await prisma.sysOperationLogArchive.create({
        data: {
          operationId: newOpId,
          username,
          operationTime: new Date(),
        },
      });
      await prisma.sysLoginInfoArchive.create({
        data: {
          infoId: oldLoginId,
          username,
          loginTime: oldArchived,
          archivedAt: oldArchived,
        },
      });

      const result = await retention.purgeArchives(30);

      expect(result.operationLogs).toBeGreaterThanOrEqual(1);
      expect(result.loginLogs).toBeGreaterThanOrEqual(1);
      const remainingOps = await prisma.sysOperationLogArchive.findMany({
        where: { username },
        select: { operationId: true },
      });
      expect(remainingOps.map((row) => row.operationId)).toEqual([newOpId]);
      expect(
        await prisma.sysLoginInfoArchive.count({
          where: { infoId: oldLoginId },
        }),
      ).toBe(0);
    });

    it("并发执行不产生重复归档", async () => {
      const concUsername = `itest_lg_conc_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      await prisma.sysOperationLog.create({
        data: {
          businessType: 1,
          requestMethod: 1,
          requestModule: "T",
          requestUrl: "/t",
          calledMethod: "T",
          operatorType: 1,
          username: concUsername,
          operatorIp: "127.0.0.1",
          status: 1,
          operationTime: oldDate,
        },
      });

      await Promise.all([retention.cleanup(30), retention.cleanup(30)]);

      const archivedOps = await prisma.sysOperationLogArchive.count({
        where: { username: concUsername },
      });
      const liveOps = await prisma.sysOperationLog.count({
        where: { username: concUsername },
      });
      expect(archivedOps).toBe(1);
      expect(liveOps).toBe(0);
    });

    it("重复内容的不同主键日志都应先归档再删除", async () => {
      const username = `itest_lg_dup_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const baseId = 8_000_000n + (BigInt(ts) % 1_000_000n);
      const archivedContent = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        requestUrl: "/dup",
        calledMethod: "T",
        operatorType: 1,
        username,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      // 归档表已有一条同内容旧记录（主键不同）
      await prisma.sysOperationLogArchive.create({
        data: { ...archivedContent, operationId: baseId },
      });
      // 在线表再出现一条同内容、不同主键的记录
      await prisma.sysOperationLog.create({
        data: { ...archivedContent, operationId: baseId + 1n },
      });

      await retention.cleanup(30);

      const live = await prisma.sysOperationLog.count({
        where: { operationId: baseId + 1n },
      });
      const archived = await prisma.sysOperationLogArchive.count({
        where: { operationId: baseId + 1n },
      });
      expect(live).toBe(0);
      expect(archived).toBe(1);
    });

    it("同主键不同内容时应跳过，不误删也不阻塞后续日志", async () => {
      const username = `itest_lg_conflict_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const baseId = 7_000_000n + (BigInt(ts) % 1_000_000n);
      const base = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        calledMethod: "T",
        operatorType: 1,
        username,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      // 归档里是同主键但不同 URL 的旧记录
      await prisma.sysOperationLogArchive.create({
        data: { ...base, operationId: baseId, requestUrl: "/archived-old" },
      });
      await prisma.sysOperationLog.create({
        data: { ...base, operationId: baseId, requestUrl: "/live-new" },
      });
      // 后续一条正常日志应能继续归档，证明冲突行不会卡住队列
      await prisma.sysOperationLog.create({
        data: {
          ...base,
          operationId: baseId + 1n,
          requestUrl: "/live-ok",
        },
      });

      await retention.cleanup(30);

      const conflictLive = await prisma.sysOperationLog.findUnique({
        where: { operationId: baseId },
      });
      expect(conflictLive?.requestUrl).toBe("/live-new");
      const archivedConflict = await prisma.sysOperationLogArchive.findUnique({
        where: { operationId: baseId },
      });
      expect(archivedConflict?.requestUrl).toBe("/archived-old");
      const okLive = await prisma.sysOperationLog.count({
        where: { operationId: baseId + 1n },
      });
      expect(okLive).toBe(0);
    });

    it("同主键仅 operation_param 不同时批量归档应判定冲突并保留在线行", async () => {
      const username = `itest_lg_param_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const baseId = 6_000_000n + (BigInt(ts) % 1_000_000n);
      const base = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        requestUrl: "/param-conflict",
        calledMethod: "T",
        operatorType: 1,
        username,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      // 归档与在线行主键相同、旧指纹的 11 列完全相同，只有 operation_param 不同
      await prisma.sysOperationLogArchive.create({
        data: { ...base, operationId: baseId, operationParam: '{"v":"old"}' },
      });
      await prisma.sysOperationLog.create({
        data: { ...base, operationId: baseId, operationParam: '{"v":"new"}' },
      });

      const result = await retention.cleanup(30);

      expect(result.conflicted).toBe(true);
      const live = await prisma.sysOperationLog.findUnique({
        where: { operationId: baseId },
      });
      expect(live?.operationParam).toBe('{"v":"new"}');
      const archived = await prisma.sysOperationLogArchive.findUnique({
        where: { operationId: baseId },
      });
      expect(archived?.operationParam).toBe('{"v":"old"}');
    });

    it("同主键仅 operation_param 不同时单条归档应拒绝删除", async () => {
      const username = `itest_lg_param_one_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const baseId = 5_000_000n + (BigInt(ts) % 1_000_000n);
      const base = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        requestUrl: "/param-conflict-single",
        calledMethod: "T",
        operatorType: 1,
        username,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      await prisma.sysOperationLogArchive.create({
        data: { ...base, operationId: baseId, operationParam: '{"v":"old"}' },
      });
      await prisma.sysOperationLog.create({
        data: { ...base, operationId: baseId, operationParam: '{"v":"new"}' },
      });

      const result = await retention.archiveSingleLog("operation", baseId);

      expect(result).toBe("conflict");
      const live = await prisma.sysOperationLog.findUnique({
        where: { operationId: baseId },
      });
      expect(live?.operationParam).toBe('{"v":"new"}');
    });
    it("行被并发事务锁住时应标记 truncated 而不是误报耗尽", async () => {
      const username = `itest_lg_lock_${ts}`;
      const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      const base = {
        businessType: 1,
        requestMethod: 1,
        requestModule: "T",
        requestUrl: "/lock-test",
        calledMethod: "T",
        operatorType: 1,
        username,
        operatorIp: "127.0.0.1",
        status: 1,
        operationTime: oldDate,
      };
      const lockedLog = await prisma.sysOperationLog.create({ data: base });
      const freeLog = await prisma.sysOperationLog.create({ data: base });

      await prisma.$transaction(async (tx) => {
        // 另一个连接持有该行锁，cleanup 的 SKIP LOCKED 会跳过它
        await tx.$queryRaw`
          SELECT operation_id FROM sys_operation_log
          WHERE operation_id = ${lockedLog.operationId}
          FOR UPDATE
        `;

        const result = await retention.cleanup(30);

        expect(result.truncated).toBe(true);
      });

      // 被锁定的行仍在在线表；未锁定的行已归档并删除
      const lockedLive = await prisma.sysOperationLog.count({
        where: { operationId: lockedLog.operationId },
      });
      const freeLive = await prisma.sysOperationLog.count({
        where: { operationId: freeLog.operationId },
      });
      expect(lockedLive).toBe(1);
      expect(freeLive).toBe(0);
    });
  });
});
