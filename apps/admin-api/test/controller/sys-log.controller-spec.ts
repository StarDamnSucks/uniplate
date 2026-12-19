/**
 * @file 日志管理模块控制器契约测试
 *
 * 测试日志管理接口：
 * - GET    /sys-logs/operations      获取操作日志列表
 * - GET    /sys-logs/operations/:id  获取操作日志详情
 * - DELETE /sys-logs/operations/:id  删除操作日志
 * - GET    /sys-logs/logins          获取登录日志列表
 * - DELETE /sys-logs/logins/:id      删除登录日志
 * - DELETE /sys-logs/operations/batch 批量清理操作日志（异步任务）
 * - DELETE /sys-logs/logins/batch     批量清理登录日志（异步任务）
 * - GET    /sys-logs/cleanup-tasks/:taskId 查询日志批量清理任务状态
 * - GET    /sys-logs/logins/:id/sensitive 查看登录日志敏感字段
 */

import { INestApplication, NotFoundException } from "@nestjs/common";
import request from "supertest";
import { SysLogController } from "@/system/log/sys-log.controller";
import {
  SysLogService,
  type LoginLogResponseDto,
  type OperationLogSummaryDto,
} from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";
import { expectSwaggerShape } from "../helpers/swagger-contract";
import { TEST_USER } from "../helpers/mock-jwt-guard";

/** 模拟日志服务 */
const mockSysLogService = {
  getOperationLogs: vi.fn(),
  getOperationLog: vi.fn(),
  deleteOperationLog: vi.fn(),
  batchDeleteOperationLogs: vi.fn(),
  getLoginLogs: vi.fn(),
  deleteLoginLog: vi.fn(),
  batchDeleteLoginLogs: vi.fn(),
  getCleanupTask: vi.fn(),
  revealLoginLogSensitiveFields: vi.fn(),
};

/** 测试操作日志数据 */
const mockOperationLog = {
  operationId: "1",
  businessType: 1,
  requestMethod: 1,
  requestModule: "用户管理",
  requestUrl: "/sys-users",
  calledMethod: "SysUserController.create",
  operatorType: 1,
  userId: "1",
  username: "admin",
  operatorIp: "127.0.0.1",
  operatorLocation: null,
  deptId: "10",
  deptName: "研发部",
  status: 1,
  costTime: 12,
  operationTime: "2026-10-28T00:00:00.000Z",
} satisfies OperationLogSummaryDto;

/** 测试登录日志数据 */
const mockLoginLog = {
  infoId: "1",
  username: "admin",
  ipAddress: "127.0.0.1",
  loginLocation: "内网IP",
  browser: "Chrome",
  operationSystem: "Mac OS",
  status: 1,
  msg: "登录成功",
  loginTime: "2026-10-28T00:00:00.000Z",
} satisfies LoginLogResponseDto;

describe("日志管理模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [SysLogController],
      providers: [{ provide: SysLogService, useValue: mockSysLogService }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /sys-logs/operations", () => {
    it("获取操作日志列表应返回分页对象", () => {
      mockSysLogService.getOperationLogs.mockResolvedValue({
        rows: [mockOperationLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/operations")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data.rows)).toBe(true);
          expect(res.body.data.total).toBe(1);
          expect(res.body.data.rows[0].requestModule).toBe("用户管理");
          expect(Array.isArray(res.body.data)).toBe(false);
          expectSwaggerShape("OperationLogListResponseDto", res.body.data);
        });
    });

    it("支持按用户名筛选", () => {
      mockSysLogService.getOperationLogs.mockResolvedValue({
        rows: [mockOperationLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/operations?username=admin")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.getOperationLogs).toHaveBeenCalledWith(
            expect.objectContaining({ username: "admin" }),
            TEST_USER,
          );
        });
    });

    it("支持按业务类型筛选", () => {
      mockSysLogService.getOperationLogs.mockResolvedValue({
        rows: [mockOperationLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/operations?businessType=1")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.getOperationLogs).toHaveBeenCalledWith(
            expect.objectContaining({ businessType: 1 }),
            TEST_USER,
          );
        });
    });

    it("支持分页参数", () => {
      mockSysLogService.getOperationLogs.mockResolvedValue({
        rows: [mockOperationLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/operations?pageNum=2&pageSize=5")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.getOperationLogs).toHaveBeenCalledWith(
            expect.objectContaining({ pageNum: 2, pageSize: 5 }),
            TEST_USER,
          );
        });
    });
  });

  describe("GET /sys-logs/operations/:id", () => {
    it("应返回完整日志详情", () => {
      mockSysLogService.getOperationLog.mockResolvedValue({
        ...mockOperationLog,
        operationParam: '{"username":"admin"}',
        operationResult: '{"code":0}',
        errorStack: "boom",
      });

      return request(app.getHttpServer())
        .get("/sys-logs/operations/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.operationParam).toBe('{"username":"admin"}');
          expectSwaggerShape("OperationLogResponseDto", res.body.data);
        });
    });
  });

  describe("DELETE /sys-logs/operations/:id", () => {
    it("删除操作日志成功应返回删除后的对象", () => {
      mockSysLogService.deleteOperationLog.mockResolvedValue({
        ...mockOperationLog,
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });

    it("删除时应把当前登录用户传给服务（用于数据权限）", () => {
      mockSysLogService.deleteOperationLog.mockResolvedValue({
        ...mockOperationLog,
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/1")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.deleteOperationLog).toHaveBeenCalledWith(
            BigInt(1),
            TEST_USER,
          );
        });
    });
  });

  describe("GET /sys-logs/logins", () => {
    it("获取登录日志列表应返回分页对象", () => {
      mockSysLogService.getLoginLogs.mockResolvedValue({
        rows: [mockLoginLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/logins")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(Array.isArray(res.body.data.rows)).toBe(true);
          expect(res.body.data.total).toBe(1);
          expect(res.body.data.rows[0].username).toBe("admin");
          expectSwaggerShape("LoginLogListResponseDto", res.body.data);
          expect(Array.isArray(res.body.data)).toBe(false);
        });
    });

    it("支持按用户名筛选", () => {
      mockSysLogService.getLoginLogs.mockResolvedValue({
        rows: [mockLoginLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/logins?username=admin")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.getLoginLogs).toHaveBeenCalledWith(
            expect.objectContaining({ username: "admin" }),
            TEST_USER,
          );
        });
    });

    it("支持按状态筛选", () => {
      mockSysLogService.getLoginLogs.mockResolvedValue({
        rows: [mockLoginLog],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/logins?status=1")
        .expect(200)
        .expect(() => {
          expect(mockSysLogService.getLoginLogs).toHaveBeenCalledWith(
            expect.objectContaining({ status: 1 }),
            TEST_USER,
          );
        });
    });
  });

  describe("DELETE /sys-logs/logins/:id", () => {
    it("删除登录日志成功应返回删除后的对象", () => {
      mockSysLogService.deleteLoginLog.mockResolvedValue({
        ...mockLoginLog,
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/logins/1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });
  });

  describe("DELETE /sys-logs/operations/batch", () => {
    it("批量清理操作日志受理成功应返回 202 与任务 ID", () => {
      mockSysLogService.batchDeleteOperationLogs.mockResolvedValue({
        taskId: "task-op-1",
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/batch?beforeDate=2026-01-01")
        .expect(202)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toEqual({ taskId: "task-op-1" });
        });
    });

    it("批量清理应把当前登录用户传给服务（用于数据权限）", () => {
      mockSysLogService.batchDeleteOperationLogs.mockResolvedValue({
        taskId: "task-op-2",
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/batch?beforeDate=2026-01-01")
        .expect(202)
        .expect(() => {
          expect(
            mockSysLogService.batchDeleteOperationLogs,
          ).toHaveBeenCalledWith("2026-01-01", TEST_USER);
        });
    });
  });

  describe("DELETE /sys-logs/logins/batch", () => {
    it("批量清理登录日志受理成功应返回 202 与任务 ID", () => {
      mockSysLogService.batchDeleteLoginLogs.mockResolvedValue({
        taskId: "task-login-1",
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/logins/batch?beforeDate=2026-01-01")
        .expect(202)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toEqual({ taskId: "task-login-1" });
        });
    });
  });

  describe("GET /sys-logs/cleanup-tasks/:taskId", () => {
    it("应返回任务状态与进度，并把当前用户传给服务（用于归属校验）", () => {
      mockSysLogService.getCleanupTask.mockResolvedValue({
        taskId: "task-op-1",
        domain: "operation",
        status: "running",
        deleted: 20,
        truncated: false,
        conflicted: false,
        error: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:01.000Z",
        finishedAt: null,
      });

      return request(app.getHttpServer())
        .get("/sys-logs/cleanup-tasks/task-op-1")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data).toMatchObject({
            taskId: "task-op-1",
            status: "running",
            deleted: 20,
          });
          expect(mockSysLogService.getCleanupTask).toHaveBeenCalledWith(
            "task-op-1",
            TEST_USER,
          );
        });
    });

    it("任务不存在或不属于当前用户时应返回 404", () => {
      mockSysLogService.getCleanupTask.mockRejectedValue(
        new NotFoundException({
          code: 16001,
          message: "日志清理任务不存在或已过期",
        }),
      );

      return request(app.getHttpServer())
        .get("/sys-logs/cleanup-tasks/missing")
        .expect(404)
        .expect((res) => {
          expect(res.body.message).toBe("日志清理任务不存在或已过期");
          expect(res.body.data).toBeNull();
        });
    });
  });

  describe("GET /sys-logs/logins/:id/sensitive", () => {
    it("应返回服务端读取的敏感字段并带上请求上下文", () => {
      mockSysLogService.revealLoginLogSensitiveFields.mockResolvedValue({
        fields: { ipAddress: "127.0.0.1" },
      });

      return request(app.getHttpServer())
        .get("/sys-logs/logins/1/sensitive?field=ipAddress")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.fields.ipAddress).toBe("127.0.0.1");
          expect(
            mockSysLogService.revealLoginLogSensitiveFields,
          ).toHaveBeenCalledWith(
            BigInt(1),
            "ipAddress",
            TEST_USER,
            expect.objectContaining({
              method: "GET",
              url: expect.stringContaining("/sys-logs/logins/1/sensitive"),
            }),
          );
          expectSwaggerShape("SensitiveFieldsResponseDto", res.body.data);
        });
    });

    it("省略 field 时请求全部可查看字段", () => {
      mockSysLogService.revealLoginLogSensitiveFields.mockResolvedValue({
        fields: { ipAddress: "127.0.0.1" },
      });

      return request(app.getHttpServer())
        .get("/sys-logs/logins/1/sensitive")
        .expect(200)
        .expect(() => {
          expect(
            mockSysLogService.revealLoginLogSensitiveFields,
          ).toHaveBeenCalledWith(
            BigInt(1),
            undefined,
            TEST_USER,
            expect.anything(),
          );
        });
    });

    it("目标不在数据范围内应返回 404", () => {
      mockSysLogService.revealLoginLogSensitiveFields.mockRejectedValue(
        new NotFoundException({
          code: 16001,
          message: "登录日志不存在",
        }),
      );

      return request(app.getHttpServer())
        .get("/sys-logs/logins/999/sensitive")
        .expect(404)
        .expect((res) => {
          expect(res.body.code).toBe(16001);
          expect(res.body.data).toBeNull();
        });
    });

    it("字段名超长应返回 400", () => {
      return request(app.getHttpServer())
        .get(`/sys-logs/logins/1/sensitive?field=${"a".repeat(65)}`)
        .expect(400);
    });
  });
});
