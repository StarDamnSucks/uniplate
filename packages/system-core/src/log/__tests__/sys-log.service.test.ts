/**
 * @file 日志管理服务单元测试
 *
 * 测试 SysLogService 的业务逻辑：
 * - 操作日志查询（分页、筛选、数据权限）
 * - 操作日志物理删除
 * - 登录日志查询和删除
 * - 批量清理的数据权限范围
 */

import { NotFoundException, ConflictException } from "@nestjs/common";
import type { CurrentUser } from "@uniplate/server-core";
import {
  LOGIN_LOG_SELECT,
  OPERATION_LOG_DETAIL_SELECT,
  OPERATION_LOG_SUMMARY_SELECT,
  SysLogService,
} from "../sys-log.service";

const mockPrisma = {
  sysOperationLog: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  sysLoginInfo: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  // 数据权限解析会查询角色/部门/用户
  sysUserRole: { findMany: vi.fn() },
  sysRole: { findMany: vi.fn() },
  sysRoleDept: { findMany: vi.fn() },
  sysDept: { findMany: vi.fn() },
  sysUser: { findMany: vi.fn() },
};

const mockRetention = {
  archiveBefore: vi.fn(),
  archiveSingleLog: vi.fn(),
};

const mockSensitiveAudit = {
  record: vi.fn().mockResolvedValue(undefined),
};

const mockCleanupTasks = {
  enqueue: vi.fn(),
  getTask: vi.fn(),
};

// 单测不关心缓存：直接执行 loader，保证每次都走真实的解析逻辑
const mockCacheHelper = {
  getOrSetVersioned: vi.fn(
    (_key: string, _versionKey: string, loader: () => Promise<unknown>) =>
      loader(),
  ),
};

/** 管理员：不受数据范围限制 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  userType: "admin",
  isAdmin: true,
  deptId: null,
  roleIds: [],
  status: 1,
};

/** 普通用户：部门 10，角色 2 */
const scopedUser: CurrentUser = {
  id: "42",
  username: "alice",
  nickname: "alice",
  userType: "user",
  isAdmin: false,
  deptId: "10",
  roleIds: ["2"],
  status: 1,
};

/** 让普通用户的角色解析为指定数据范围 */
function mockDataScope(dataScope: number): void {
  mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
  mockPrisma.sysRole.findMany.mockResolvedValue([
    { roleId: BigInt(2), dataScope },
  ]);
}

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
    // 单测里的「后台执行」在 enqueue 内同步跑完 execute，便于断言归档参数
    mockCleanupTasks.enqueue.mockImplementation(async (input: any) => {
      await input.execute(() => {});
      return { taskId: "task-1" };
    });
    mockCleanupTasks.getTask.mockResolvedValue(undefined);
    // 默认：普通用户角色数据范围为「本部门」
    mockDataScope(3);
    mockPrisma.sysUser.findMany.mockResolvedValue([]);
    service = new SysLogService(
      mockPrisma as any,
      mockRetention as any,
      mockCacheHelper as any,
      mockCleanupTasks as any,
      mockSensitiveAudit as any,
    );
  });

  describe("getOperationLogs", () => {
    it("应使用默认分页参数（pageSize=10, pageNum=1）", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      const result = await service.getOperationLogs({}, adminUser);
      expect(result.pageNum).toBe(1);
      expect(result.pageSize).toBe(10);
      expect(result.total).toBe(0);
    });

    it("应支持按用户名筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ username: "admin" }, adminUser);
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.username).toEqual({
        contains: "admin",
        mode: "insensitive",
      });
    });

    it("operName 与 username 同时传入时应保留 operName", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs(
        { operName: "alice", username: "bob" },
        adminUser,
      );

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.username).toEqual({
        contains: "alice",
        mode: "insensitive",
      });
    });

    it("应支持按状态筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ status: 1 }, adminUser);
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.status).toBe(1);
    });

    it("应支持按业务类型筛选", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      await service.getOperationLogs({ businessType: 2 }, adminUser);
      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.businessType).toBe(2);
    });

    it("应支持自定义分页参数", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);
      const result = await service.getOperationLogs(
        { pageSize: 20, pageNum: 3 },
        adminUser,
      );
      expect(result.pageNum).toBe(3);
      expect(result.pageSize).toBe(20);
    });

    it("列表查询应只选择摘要字段", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, adminUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.select).toEqual(OPERATION_LOG_SUMMARY_SELECT);
      expect(callArgs.select.operationParam).toBeUndefined();
      expect(callArgs.select.operationResult).toBeUndefined();
      expect(callArgs.select.errorStack).toBeUndefined();
    });

    it("应按时间和 operationId 稳定排序", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, adminUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { operationTime: "desc" },
        { operationId: "desc" },
      ]);
    });

    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs(
        { sortField: "username", sortOrder: "asc" },
        adminUser,
      );

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { username: "asc" },
        { operationId: "asc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.getOperationLogs({ sortField: "operationParam" }, adminUser),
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
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue(detail);

      const result = await service.getOperationLog(BigInt(1), adminUser);

      expect(result).toEqual(detail);
      expect(mockPrisma.sysOperationLog.findFirst).toHaveBeenCalledWith({
        where: { operationId: BigInt(1) },
        select: OPERATION_LOG_DETAIL_SELECT,
      });
    });

    it("详情应脱敏 errorStack 中的库表名与源码路径", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(2),
        errorStack:
          "Invalid `prisma.sysUser.create()` invocation in /app/src/user.ts:12\n" +
          "Unique constraint failed on the fields: (`username`)",
      });

      const result = await service.getOperationLog(BigInt(2), adminUser);

      expect(result.errorStack).not.toContain("sysUser");
      expect(result.errorStack).not.toContain("/app/src");
      expect(result.errorStack).toContain("<identifier>");
      expect(result.errorStack).toContain("<path>");
    });

    it("详情应再次脱敏历史请求参数中的密码", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(3),
        operationParam: JSON.stringify({
          username: "admin",
          password: "plain-text",
        }),
        operationResult: JSON.stringify({ token: "secret-token" }),
        errorStack: null,
      });

      const result = await service.getOperationLog(BigInt(3), adminUser);

      expect(result.operationParam).toContain('"password":"***"');
      expect(result.operationParam).not.toContain("plain-text");
      expect(result.operationResult).toContain('"token":"***"');
      expect(result.operationResult).not.toContain("secret-token");
    });

    it("详情应裁剪超长参数/结果", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(4),
        operationParam: "x".repeat(10_000),
        operationResult: null,
        errorStack: null,
      });

      const result = await service.getOperationLog(BigInt(4), adminUser);

      expect(result.operationParam).toHaveLength(4001);
      expect(result.operationParam?.endsWith("…")).toBe(true);
    });

    it("不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue(null);
      await expect(
        service.getOperationLog(BigInt(999), adminUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("deleteOperationLog", () => {
    it("删除前必须先把该行搬入归档表", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });

      await expect(
        service.deleteOperationLog(BigInt(1), adminUser),
      ).resolves.toEqual({ success: true });
      expect(mockRetention.archiveSingleLog).toHaveBeenCalledWith(
        "operation",
        BigInt(1),
      );
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("在线行已被并发删除时应按幂等成功返回", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("missing");

      await expect(
        service.deleteOperationLog(BigInt(1), adminUser),
      ).resolves.toEqual({ success: true });
    });

    it("归档冲突时应拒绝删除", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("conflict");

      await expect(
        service.deleteOperationLog(BigInt(1), adminUser),
      ).rejects.toThrow(ConflictException);
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("拒绝删除保留期内（默认 180 天内）的操作日志", async () => {
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(),
      });

      await expect(
        service.deleteOperationLog(BigInt(1), adminUser),
      ).rejects.toThrow("180 天");
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
    });

    it("配置更长保留期时应按配置校验", async () => {
      vi.stubEnv("LOG_RETENTION_DAYS", "180");
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
        operationTime: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      });

      await expect(
        service.deleteOperationLog(BigInt(1), adminUser),
      ).rejects.toThrow("180 天");
      expect(mockPrisma.sysOperationLog.delete).not.toHaveBeenCalled();
      vi.unstubAllEnvs();
    });
  });

  describe("getLoginLogs", () => {
    it("应使用默认分页参数返回登录日志", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);
      const result = await service.getLoginLogs({}, adminUser);
      expect(result.pageNum).toBe(1);
      expect(result.pageSize).toBe(10);
      expect(result.total).toBe(0);
    });

    it("应支持按用户名筛选登录日志", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);
      await service.getLoginLogs({ username: "admin" }, adminUser);
      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.username).toEqual({
        contains: "admin",
        mode: "insensitive",
      });
    });

    it("应按时间和 infoId 稳定排序", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({}, adminUser);

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { loginTime: "desc" },
        { infoId: "desc" },
      ]);
    });

    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs(
        { sortField: "ipAddress", sortOrder: "desc" },
        adminUser,
      );

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { ipAddress: "desc" },
        { infoId: "desc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.getLoginLogs({ sortField: "userAgent" }, adminUser),
      ).rejects.toThrow("不支持的排序字段：userAgent");
    });
  });

  describe("deleteLoginLog", () => {
    it("删除前必须先把该行搬入归档表", async () => {
      mockPrisma.sysLoginInfo.findFirst.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });

      await service.deleteLoginLog(BigInt(1), adminUser);

      expect(mockRetention.archiveSingleLog).toHaveBeenCalledWith(
        "login",
        BigInt(1),
      );
      // 单条删除不再直接 delete：归档 SQL 内部完成「写入归档 + 删除在线行」
      expect(mockPrisma.sysLoginInfo.delete).not.toHaveBeenCalled();
    });

    it("归档冲突时应拒绝删除", async () => {
      mockPrisma.sysLoginInfo.findFirst.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
      });
      mockRetention.archiveSingleLog.mockResolvedValue("conflict");

      await expect(
        service.deleteLoginLog(BigInt(1), adminUser),
      ).rejects.toThrow(ConflictException);
    });

    it("拒绝删除保留期内的登录日志", async () => {
      mockPrisma.sysLoginInfo.findFirst.mockResolvedValue({
        infoId: BigInt(1),
        loginTime: new Date(),
      });

      await expect(
        service.deleteLoginLog(BigInt(1), adminUser),
      ).rejects.toThrow("180 天");
      expect(mockRetention.archiveSingleLog).not.toHaveBeenCalled();
    });
  });

  describe("batchDeleteOperationLogs", () => {
    it("应先归档再清理指定日期前的操作日志", async () => {
      const result = await service.batchDeleteOperationLogs(
        "2026-01-01T00:00:00+08:00",
        adminUser,
      );
      expect(result).toEqual({ taskId: "task-1" });
      expect(mockCleanupTasks.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          domain: "operation",
          userId: adminUser.id,
          execute: expect.any(Function),
        }),
      );
      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({ domains: ["operation"] }),
      );
      expect(mockPrisma.sysOperationLog.deleteMany).not.toHaveBeenCalled();
    });

    it("date-only 参数应拒绝，避免按 UTC 零点多删日志", async () => {
      await expect(
        service.batchDeleteOperationLogs("2026-01-01", adminUser),
      ).rejects.toThrow("包含时区");
      expect(mockRetention.archiveBefore).not.toHaveBeenCalled();
    });

    it("截止时间不能晚于保留期下限", async () => {
      await expect(
        service.batchDeleteOperationLogs(
          new Date(Date.now() - 86400000).toISOString(),
          adminUser,
        ),
      ).rejects.toThrow("日志保留期不足");
    });

    it("未来日期应抛出 BadRequestException", async () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      await expect(
        service.batchDeleteOperationLogs(futureDate, adminUser),
      ).rejects.toThrow("不能是未来日期");
    });

    it("接口应立即返回任务 ID，不等待归档完成", async () => {
      // 归档挂起不返回，但入队受理不应等待 execute 完成
      mockRetention.archiveBefore.mockReturnValueOnce(new Promise(() => {}));
      mockCleanupTasks.enqueue.mockImplementationOnce((input: any) => {
        void input.execute(() => {});
        return Promise.resolve({ taskId: "task-1" });
      });

      const result = await service.batchDeleteOperationLogs(
        "2026-01-01T00:00:00+08:00",
        adminUser,
      );
      expect(result).toEqual({ taskId: "task-1" });
    });
  });

  describe("batchDeleteLoginLogs", () => {
    it("应先归档再清理指定日期前的登录日志", async () => {
      const result = await service.batchDeleteLoginLogs(
        "2026-01-01T00:00:00+08:00",
        adminUser,
      );
      expect(result).toEqual({ taskId: "task-1" });
      expect(mockCleanupTasks.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          domain: "login",
          userId: adminUser.id,
        }),
      );
      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({ domains: ["login"] }),
      );
      expect(mockPrisma.sysLoginInfo.deleteMany).not.toHaveBeenCalled();
    });

    it("未来日期应抛出 BadRequestException", async () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      await expect(
        service.batchDeleteLoginLogs(futureDate, adminUser),
      ).rejects.toThrow("不能是未来日期");
    });
  });

  describe("数据权限过滤", () => {
    it("管理员不查询角色、不追加数据范围条件", async () => {
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, adminUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.deptId).toBeUndefined();
      expect(callArgs.where.userId).toBeUndefined();
      expect(mockPrisma.sysUserRole.findMany).not.toHaveBeenCalled();
    });

    it("scope=3（本部门）应只查本部门日志", async () => {
      mockDataScope(3);
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, scopedUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.deptId).toEqual({ in: [BigInt(10)] });
    });

    it("scope=5（仅本人）应只查本人日志", async () => {
      mockDataScope(5);
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, scopedUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.userId).toEqual(BigInt(42));
    });

    it("用户没有任何启用角色时应拒绝全部数据（fail-closed）", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.findMany.mockResolvedValue([]);
      mockPrisma.sysOperationLog.count.mockResolvedValue(0);

      await service.getOperationLogs({}, scopedUser);

      const callArgs = mockPrisma.sysOperationLog.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.deptId).toEqual({ in: [] });
    });

    it("详情查询应同时带上 ID 与数据范围条件", async () => {
      mockDataScope(3);
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue({
        operationId: BigInt(1),
      });

      await service.getOperationLog(BigInt(1), scopedUser);

      expect(mockPrisma.sysOperationLog.findFirst).toHaveBeenCalledWith({
        where: {
          operationId: BigInt(1),
          deptId: { in: [BigInt(10)] },
        },
        select: OPERATION_LOG_DETAIL_SELECT,
      });
    });

    it("范围外的日志详情应按不存在返回 404", async () => {
      mockDataScope(3);
      mockPrisma.sysOperationLog.findFirst.mockResolvedValue(null);

      await expect(
        service.getOperationLog(BigInt(1), scopedUser),
      ).rejects.toThrow(NotFoundException);
    });

    it("登录日志部门范围应通过用户关联过滤，不查询部门全员用户名", async () => {
      mockDataScope(3);
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({}, scopedUser);

      expect(mockPrisma.sysUser.findMany).not.toHaveBeenCalled();
      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.where).toEqual({
        user: {
          is: {
            deptId: { in: [BigInt(10)] },
            deletedAt: null,
          },
        },
      });
      expect(callArgs.where.username).toBeUndefined();
      expect(callArgs.select).toEqual(LOGIN_LOG_SELECT);
    });

    it("scope=5 时登录日志只看本人用户名", async () => {
      mockDataScope(5);
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({}, scopedUser);

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.username).toEqual({ in: ["alice"] });
    });

    it("用户名筛选与部门数据范围应同时生效而不是覆盖", async () => {
      mockDataScope(3);
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({ username: "ali" }, scopedUser);

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.where).toEqual({
        username: { contains: "ali", mode: "insensitive" },
        user: {
          is: {
            deptId: { in: [BigInt(10)] },
            deletedAt: null,
          },
        },
      });
    });

    it("用户名筛选与仅本人范围冲突时应 AND 合并而不是覆盖", async () => {
      mockDataScope(5);
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(0);

      await service.getLoginLogs({ username: "ali" }, scopedUser);

      const callArgs = mockPrisma.sysLoginInfo.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.AND).toEqual([
        { username: { contains: "ali", mode: "insensitive" } },
        { username: { in: ["alice"] } },
      ]);
    });

    it("批量清理操作日志应把数据范围传给归档", async () => {
      mockDataScope(3);

      await service.batchDeleteOperationLogs(
        "2026-01-01T00:00:00+08:00",
        scopedUser,
      );

      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({
          domains: ["operation"],
          scope: { operation: { deptIds: [BigInt(10)] } },
        }),
      );
    });

    it("没有可见部门时批量清理应直接返回 0，不触碰归档", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      const result = await service.batchDeleteOperationLogs(
        "2026-01-01T00:00:00+08:00",
        scopedUser,
      );

      expect(result).toEqual({ taskId: "task-1" });
      expect(mockRetention.archiveBefore).not.toHaveBeenCalled();
    });

    it("批量清理登录日志应按本人用户名限定归档", async () => {
      mockDataScope(5);

      await service.batchDeleteLoginLogs(
        "2026-01-01T00:00:00+08:00",
        scopedUser,
      );

      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({
          domains: ["login"],
          scope: { login: { username: "alice" } },
        }),
      );
    });

    it("批量清理登录日志应按部门范围限定归档，不生成用户名 IN 列表", async () => {
      mockDataScope(3);

      await service.batchDeleteLoginLogs(
        "2026-01-01T00:00:00+08:00",
        scopedUser,
      );

      expect(mockPrisma.sysUser.findMany).not.toHaveBeenCalled();
      expect(mockRetention.archiveBefore).toHaveBeenCalledWith(
        expect.any(Date),
        expect.objectContaining({
          domains: ["login"],
          scope: { login: { deptIds: [BigInt(10)] } },
        }),
      );
    });
  });

  describe("getCleanupTask", () => {
    it("应返回任务状态，并带上查询人身份用于可见性校验", async () => {
      const task = {
        taskId: "task-1",
        domain: "operation",
        status: "running",
        deleted: 2,
        truncated: false,
        conflicted: false,
        error: null,
        createdAt: "2026-12-18T10:00:00.000Z",
        startedAt: "2026-12-18T10:00:00.001Z",
        finishedAt: null,
      };
      mockCleanupTasks.getTask.mockResolvedValueOnce(task);

      await expect(
        service.getCleanupTask("task-1", scopedUser),
      ).resolves.toEqual(task);
      expect(mockCleanupTasks.getTask).toHaveBeenCalledWith("task-1", {
        userId: "42",
        isAdmin: false,
      });
    });

    it("任务不存在、过期或无权查看时按日志不存在返回 404", async () => {
      mockCleanupTasks.getTask.mockResolvedValueOnce(null);

      await expect(
        service.getCleanupTask("missing", adminUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("敏感字段", () => {
    const requestInfo = {
      method: "GET",
      url: "/sys-logs/logins/1/sensitive",
      ip: "127.0.0.1",
    };
    const loginLogRow = {
      infoId: 1n,
      username: "admin",
      ipAddress: "192.168.1.10",
      loginLocation: "内网IP",
      browser: "Chrome",
      operationSystem: "Mac OS",
      status: 1,
      msg: "登录成功",
      loginTime: new Date("2026-01-01T00:00:00.000Z"),
    };

    it("登录日志列表应对 IP 掩码", async () => {
      mockPrisma.sysLoginInfo.findMany.mockResolvedValue([loginLogRow]);
      mockPrisma.sysLoginInfo.count.mockResolvedValue(1);

      const result = await service.getLoginLogs({}, adminUser);

      expect(result.rows[0]?.ipAddress).toBe("192.168.*.*");
    });

    it("应返回范围内日志的完整 IP 并写审计", async () => {
      mockPrisma.sysLoginInfo.findFirst.mockResolvedValue({
        ipAddress: "192.168.1.10",
      });

      const result = await service.revealLoginLogSensitiveFields(
        1n,
        "ipAddress",
        adminUser,
        requestInfo,
      );

      expect(result).toEqual({ fields: { ipAddress: "192.168.1.10" } });
      expect(mockSensitiveAudit.record).toHaveBeenCalledWith(
        { scene: "login-log", targetId: "1", fields: ["ipAddress"] },
        adminUser,
        requestInfo,
      );
    });

    it("范围外或不存在时返回 404 且不写审计", async () => {
      mockDataScope(3);
      mockPrisma.sysLoginInfo.findFirst.mockResolvedValue(null);

      await expect(
        service.revealLoginLogSensitiveFields(
          1n,
          "ipAddress",
          scopedUser,
          requestInfo,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockPrisma.sysUser.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.sysLoginInfo.findFirst).toHaveBeenCalledWith({
        where: {
          infoId: 1n,
          user: {
            is: {
              deptId: { in: [BigInt(10)] },
              deletedAt: null,
            },
          },
        },
        select: { ipAddress: true },
      });
      expect(mockSensitiveAudit.record).not.toHaveBeenCalled();
    });
  });
});
