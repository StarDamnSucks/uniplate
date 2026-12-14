/**
 * @file 日志管理服务单元测试
 *
 * 测试 SysLogService 的业务逻辑：
 * - 操作日志查询（分页、筛选）
 * - 操作日志物理删除
 * - 登录日志查询和删除
 */

import { NotFoundException, ConflictException } from "@nestjs/common";
import {
  OPERATION_LOG_SUMMARY_SELECT,
  SysLogService,
} from "../sys-log.service";

const mockPrisma = {
  sysOperationLog: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  sysLoginInfo: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
};

const mockRetention = {
  archiveBefore: vi.fn(),
  archiveSingleLog: vi.fn(),
};

describe("SysLogService", () => {
  let service: SysLogService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRetention.archiveBefore.mockResolvedValue({
      operationLogs: 5,
      loginLogs: 3,
      truncated: false,
    });
    mockRetention.archiveSingleLog.mockResolvedValue("deleted");
    service = new SysLogService(mockPrisma as any, mockRetention as any);
  });

  describe("getOperationLogs", () => {
    it("应使用默认分页参数（pageSize=10, pageNum=1）", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      const result = await service.getOperationLogs({});
      expect(result.pageNum).toBe(1);
      expect(result.pageSize).toBe(10);
      expect(result.total).toBe(0);
    });

    it("应支持按用户名筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ username: "admin" });
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.where.username).toEqual({
        contains: "admin",
        mode: "insensitive",
      });
    });

    it("operName 与 username 同时传入时应保留 operName", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({ operName: "alice", username: "bob" });

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.where.username).toEqual({
        contains: "alice",
        mode: "insensitive",
      });
    });

    it("应支持按状态筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ status: 1 });
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.where.status).toBe(1);
    });

    it("应支持按业务类型筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ businessType: 2 });
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.where.businessType).toBe(2);
    });

    it("应支持自定义分页参数", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      const result = await service.getOperationLogs({
        pageSize: 20,
        pageNum: 3,
      });
      expect(result.pageNum).toBe(3);
      expect(result.pageSize).toBe(20);
    });

    it("列表查询应只选择摘要字段", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({});

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.select).toEqual(OPERATION_LOG_SUMMARY_SELECT);
      expect(callArgs.select.operationParam).toBeUndefined();
      expect(callArgs.select.operationResult).toBeUndefined();
      expect(callArgs.select.errorStack).toBeUndefined();
    });

    it("应按时间和 operationId 稳定排序", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({});

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.orderBy).toEqual([
        { operationTime: "desc" },
        { operationId: "desc" },
      ]);
    });
    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({
        sortField: "username",
        sortOrder: "asc",
      });

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0][0];
      expect(callArgs.orderBy).toEqual([
        { username: "asc" },
        { operationId: "asc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.getOperationLogs({ sortField: "operationParam" }),
      ).rejects.toThrow("不支持的排序字段：operationParam");
    });
  });

  describe("getOperationLog", () => {
    it("应返回完整日志详情", async () => {
      const detail = {
        operationId: BigInt(1),
        operationParam: '{"username":"admin"}',
        operationResult: '{"code":0}',
        errorStack: "boom",
      };
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue(detail);

      const result = await service.getOperationLog(BigInt(1));

      expect(result).toEqual(detail);
      expect(mockPrisma.sysOperationLog.findUnique).toHaveBeenCalledWith({
        where: { operationId: BigInt(1) },
      });
    });

    it("详情应脱敏 errorStack 中的库表名与源码路径", async () => {      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(2),
        errorStack:
          "Invalid `prisma.sysUser.create()` invocation in /app/src/user.ts:12\n" +
          "Unique constraint failed on the fields: (`username`)",
      });

      const result = await service.getOperationLog(BigInt(2));

      expect(result.errorStack).not.toContain("sysUser");
      expect(result.errorStack).not.toContain("/app/src");
      expect(result.errorStack).toContain("<identifier>");
      expect(result.errorStack).toContain("<path>");
    });

    it("详情应再次脱敏历史请求参数中的密码", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(3),
        operationParam: JSON.stringify({
          username: "admin",
          password: "plain-text",
        }),
        operationResult: JSON.stringify({ token: "secret-token" }),
        errorStack: null,
      });

      const result = await service.getOperationLog(BigInt(3));

      expect(result.operationParam).toContain('"password":"***"');
      expect(result.operationParam).not.toContain("plain-text");
      expect(result.operationResult).toContain('"token":"***"');
      expect(result.operationResult).not.toContain("secret-token");
    });

    it("详情应裁剪超长参数/结果", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(4),
        operationParam: "x".repeat(10_000),
        operationResult: null,
        errorStack: null,
      });

      const result = await service.getOperationLog(BigInt(4));

      expect(result.operationParam).toHaveLength(4001);
      expect(result.operationParam?.endsWith("…")).toBe(true);
    });

    it("不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue(null);
      await expect(service.getOperationLog(BigInt(999))).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe("deleteOperationLog", () => {
    it("删除前必须先把该行搬入归档表", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });

      await expect(service.deleteOperationLog(BigInt(1))).resolves.toEqual({
        success: true,
      });
      expect(mockRetention.archiveSingleLog).toHaveBeenCalledWith(
        "operation",
        BigInt(1),
      );
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("在线行已被并发删除时应按幂等成功返回", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("missing");

      await expect(service.deleteOperationLog(BigInt(1))).resolves.toEqual({
        success: true,
      });
    });

    it("归档冲突时应拒绝删除", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("conflict");

      await expect(service.deleteOperationLog(BigInt(1))).rejects.toThrow(
        ConflictException,
      );
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("拒绝删除保留期内（默认 180 天内）的操作日志", async () => {
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(),
      });

      await expect(service.deleteOperationLog(BigInt(1))).rejects.toThrow(
        "180 天",
      );
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("配置更长保留期时应按配置校验", async () => {
      vi.stubEnv("LOG_RETENTION_DAYS", "180");
      mockPrisma.sysOperationLog.findUnique.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      });

      await expect(service.deleteOperationLog(BigInt(1))).rejects.toThrow(
        "180 天",
      );
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
      vi.unstubAllEnvs();
    });
  });

  describe("getLoginLogs", () => {
    it("应使用默认分页参数返回登录日志", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);
      const result = await service.getLoginLogs({});
      expect(result.pageNum).toBe(1);
      expect(result.pageSize).toBe(10);
      expect(result.total).toBe(0);
    });

    it("应支持按用户名筛选登录日志", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);
      await service.getLoginLogs({ username: "admin" });
      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0][0];
      expect(callArgs.where.username).toEqual({
        contains: "admin",
        mode: "insensitive",
      });
    });

    it("应按时间和 infoId 稳定排序", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({});

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0][0];
      expect(callArgs.orderBy).toEqual([
        { loginTime: "desc" },
        { infoId: "desc" },
      ]);
    });

    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({ sortField: "ipAddress", sortOrder: "desc" });

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0][0];
      expect(callArgs.orderBy).toEqual([
        { ipAddress: "desc" },
        { infoId: "desc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.getLoginLogs({ sortField: "userAgent" }),
      ).rejects.toThrow("不支持的排序字段：userAgent");
    });
  });

  describe("deleteLoginLog", () => {
    it("删除前必须先把该行搬入归档表", async () => {
      mockPrisma.sysLoginInfo.findUnique.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });

      await service.deleteLoginLog(BigInt(1));

      expect(mockRetention.archiveSingleLog).toHaveBeenCalledWith(
        "login",
        BigInt(1),
      );
      // 单条删除不再直接 delete：归档 SQL 内部完成「写入归档 + 删除在线行」
      expect(mockPrisma.sysLoginInfo.delete).not.toHaveBeenCalled();
    });

    it("归档冲突时应拒绝删除", async () => {
      mockPrisma.sysLoginInfo.findUnique.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("conflict");

      await expect(service.deleteLoginLog(BigInt(1))).rejects.toThrow(
        ConflictException,
      );
    });

    it("拒绝删除保留期内的登录日志", async () => {
      mockPrisma.sysLoginInfo.findUnique.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(),
      });

      await expect(service.deleteLoginLog(BigInt(1))).rejects.toThrow("180 天");
      expect(mockRetention.archiveSingleLog).not.toHaveBeenCalled();
    });
  });

  describe("batchDeleteOperationLogs", () => {
    it("应先归档再清理指定日期前的操作日志", async () => {
      const result = await service.batchDeleteOperationLogs(
        "2026-01-01T00:00:00+08:00",
      );
      expect(result.count).toBe(5);
      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({ domains: ["operation"] }),
      );
      expect(mockPrisma.sysOperationLog.deleteMany).not.toHaveBeenCalled();
    });

    it("date-only 参数应拒绝，避免按 UTC 零点多删日志", async () => {
      await expect(
        service.batchDeleteOperationLogs("2026-01-01"),
      ).rejects.toThrow("包含时区");
      expect(mockRetention.archiveBefore).not.toHaveBeenCalled();
    });

    it("截止时间不能晚于保留期下限", async () => {
      await expect(
        service.batchDeleteOperationLogs(
          new Date(Date.now() - 86400000).toISOString(),
        ),
      ).rejects.toThrow("日志保留期不足");
    });

    it("未来日期应抛出 BadRequestException", async () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      await expect(
        service.batchDeleteOperationLogs(futureDate),
      ).rejects.toThrow("不能是未来日期");
    });
  });

  describe("batchDeleteLoginLogs", () => {
    it("应先归档再清理指定日期前的登录日志", async () => {
      const result = await service.batchDeleteLoginLogs(
        "2026-01-01T00:00:00+08:00",
      );
      expect(result.count).toBe(3);
      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({ domains: ["login"] }),
      );
      expect(mockPrisma.sysLoginInfo.deleteMany).not.toHaveBeenCalled();
    });

    it("未来日期应抛出 BadRequestException", async () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      await expect(service.batchDeleteLoginLogs(futureDate)).rejects.toThrow(
        "不能是未来日期",
      );
    });
  });
});
