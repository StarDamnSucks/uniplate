/**
 * @file 日志管理模块控制器契约测试
 *
 * 测试日志管理接口：
 * - GET    /sys-logs/operations      获取操作日志列表
 * - GET    /sys-logs/operations/:id  获取操作日志详情
 * - DELETE /sys-logs/operations/:id  删除操作日志
 * - GET    /sys-logs/logins          获取登录日志列表
 * - DELETE /sys-logs/logins/:id      删除登录日志
 * - POST   /sys-logs/sensitive-access 记录敏感信息查看审计
 */

import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { SysLogController } from "@/system/log/sys-log.controller";
import {
  SysLogService,
  type LoginLogResponseDto,
  type OperationLogSummaryDto,
} from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";
import { expectSwaggerShape } from "./helpers/swagger-contract";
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
    it("批量清理操作日志成功应返回删除数量", () => {
      mockSysLogService.batchDeleteOperationLogs.mockResolvedValue({
        count: 5,
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/batch?beforeDate=2026-01-01")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.count).toBe(5);
        });
    });

    it("批量清理应把当前登录用户传给服务（用于数据权限）", () => {
      mockSysLogService.batchDeleteOperationLogs.mockResolvedValue({
        count: 5,
      });

      return request(app.getHttpServer())
        .delete("/sys-logs/operations/batch?beforeDate=2026-01-01")
        .expect(200)
        .expect(() => {
          expect(
            mockSysLogService.batchDeleteOperationLogs,
          ).toHaveBeenCalledWith("2026-01-01", TEST_USER);
        });
    });
  });

  describe("DELETE /sys-logs/logins/batch", () => {
    it("批量清理登录日志成功应返回删除数量", () => {
      mockSysLogService.batchDeleteLoginLogs.mockResolvedValue({ count: 3 });

      return request(app.getHttpServer())
        .delete("/sys-logs/logins/batch?beforeDate=2026-01-01")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.count).toBe(3);
        });
    });
  });

  describe("POST /sys-logs/sensitive-access", () => {
    it("合法请求应返回成功标记", () => {
      return request(app.getHttpServer())
        .post("/sys-logs/sensitive-access")
        .send({ scene: "user-list", field: "email", targetId: "1" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
        });
    });

    it("targetId 可省略", () => {
      return request(app.getHttpServer())
        .post("/sys-logs/sensitive-access")
        .send({ scene: "login-log", field: "ipaddr" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
        });
    });

    it("缺少必填字段应返回 400", () => {
      return request(app.getHttpServer())
        .post("/sys-logs/sensitive-access")
        .send({ field: "email" })
        .expect(400);
    });

    it("拒绝未声明的字段", () => {
      return request(app.getHttpServer())
        .post("/sys-logs/sensitive-access")
        .send({ scene: "user-list", field: "email", value: "a@b.com" })
        .expect(400);
    });
  });
});
