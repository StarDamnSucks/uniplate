/**
 * @file 权限守卫单元测试
 *
 * 测试 PermissionsGuard 的权限校验逻辑：
 * - 未设置权限要求时放行
 * - 无用户信息时拒绝
 * - 管理员用户跳过权限校验
 * - 非管理员用户无权限时拒绝
 */

import { PermissionsGuard } from "../permissions.guard";
import { Reflector } from "@nestjs/core";
import { ExecutionContext } from "@nestjs/common";

const mockPrisma = {
  sysUserRole: { findMany: vi.fn() },
  $queryRaw: vi.fn().mockResolvedValue([]),
};

const mockEval = vi.fn();
const mockRedis = {
  get: vi.fn().mockResolvedValue(null),
  setMembers: vi.fn().mockResolvedValue([]),
  evalLua: mockEval,
  expire: vi.fn(),
  del: vi.fn().mockResolvedValue(undefined),
  getClient: vi.fn().mockReturnValue({ eval: mockEval }),
};

describe("PermissionsGuard", () => {
  let guard: PermissionsGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new PermissionsGuard(
      reflector,
      mockPrisma as any,
      mockRedis as any,
    );
    vi.clearAllMocks();
    mockPrisma.$queryRaw.mockResolvedValue([]);
    mockRedis.get.mockResolvedValue(null);
    mockRedis.setMembers.mockResolvedValue([]);
    // 默认：权限缓存未命中（版本 0、无成员）
    mockEval.mockResolvedValue(["0", "0", 0, []]);
    mockRedis.getClient.mockReturnValue({ eval: mockEval });
  });

  /**
   * 创建模拟的执行上下文
   *
   * @param user - 模拟的用户对象
   * @param permissions - 路由所需的权限列表
   * @returns 模拟的 ExecutionContext
   */
  function createContext(user?: any, permissions?: string[]) {
    const handler = () => {};
    const classRef = class {};

    if (permissions) {
      Reflect.defineMetadata("permissions", permissions, handler);
    }

    return {
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
      getHandler: () => handler,
      getClass: () => classRef,
    } as unknown as ExecutionContext;
  }

  it("未设置权限要求时应放行", async () => {
    const context = createContext({ id: 1 });
    expect(await guard.canActivate(context)).toBe(true);
  });

  it("无用户信息时应抛出 UnauthorizedException", async () => {
    const context = createContext(undefined, ["system:user:list"]);
    await expect(guard.canActivate(context)).rejects.toThrow("未认证的请求");
  });

  it("管理员用户应跳过权限校验直接放行", async () => {
    const context = createContext({ id: 1, isAdmin: true, status: 1 }, [
      "system:user:delete",
    ]);
    expect(await guard.canActivate(context)).toBe(true);
  });

  it("被禁用用户（管理员）应放行（权限守卫不检查状态，JwtStrategy 已处理）", async () => {
    const context = createContext({ id: 1, isAdmin: true, status: 0 }, [
      "system:user:delete",
    ]);
    expect(await guard.canActivate(context)).toBe(true);
  });

  it("非管理员用户无角色时应被拒绝", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);
    await expect(guard.canActivate(context)).rejects.toThrow(
      "权限不足，无法访问该资源",
    );
  });

  it("权限查询应过滤停用/已删除角色", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);
    await expect(guard.canActivate(context)).rejects.toThrow();

    const sql = (
      (mockPrisma.$queryRaw.mock.calls[0]?.[0] as string[] | undefined) ?? []
    ).join(" ");
    expect(sql).toContain("sys_role");
    expect(sql).toContain("r.status = 1");
    expect(sql).toContain("r.deleted_at IS NULL");
  });

  it("anyOf 权限命中任意一个时应放行", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:user:add" },
    ]);
    const handler = () => {};
    const classRef = class {};
    Reflect.defineMetadata(
      "anyPermissions",
      ["system:user:add", "system:user:edit"],
      handler,
    );
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 2, isAdmin: false, status: 1 } }),
      }),
      getHandler: () => handler,
      getClass: () => classRef,
    } as unknown as ExecutionContext;

    expect(await guard.canActivate(context)).toBe(true);
  });

  it("anyOf 权限一个都不命中时应拒绝", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:role:list" },
    ]);
    const handler = () => {};
    const classRef = class {};
    Reflect.defineMetadata(
      "anyPermissions",
      ["system:user:add", "system:user:edit"],
      handler,
    );
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 2, isAdmin: false, status: 1 } }),
      }),
      getHandler: () => handler,
      getClass: () => classRef,
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toThrow(
      "权限不足，无法访问该资源",
    );
  });

  it("非管理员用户有权限时应放行", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:user:list" },
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);
    expect(await guard.canActivate(context)).toBe(true);
  });

  it("非管理员用户无匹配权限时应被拒绝", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:role:list" },
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);
    await expect(guard.canActivate(context)).rejects.toThrow(
      "权限不足，无法访问该资源",
    );
  });

  it("缓存命中时应只发起一次 Redis 往返，不再查询数据库", async () => {
    mockEval.mockResolvedValueOnce([
      "3",
      "3",
      1,
      ["system:user:list", "__VER__3", "__GVER__3"],
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);

    expect(await guard.canActivate(context)).toBe(true);
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    // 版本号与 SMEMBERS 在同一个 Lua 内读取，只消耗一次往返
    expect(mockEval).toHaveBeenCalledTimes(1);
    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockRedis.setMembers).not.toHaveBeenCalled();
    const [script, keys] = mockEval.mock.calls[0] ?? [];
    expect(script).toContain("SMEMBERS");
    expect(keys).toEqual(["perm:user:2", "perm:ver:2", "perm:ver:global"]);
  });

  it("缓存版本不匹配时应视为未命中并重新查库", async () => {
    // Lua 在 Redis 内比较版本标记，不匹配时返回 hit=0
    mockEval
      .mockResolvedValueOnce(["4", "4", 0, []])
      .mockResolvedValueOnce(1);
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:user:list" },
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);

    expect(await guard.canActivate(context)).toBe(true);
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
    expect(mockEval).toHaveBeenCalledTimes(2);
  });

  it("回写缓存时应通过 Lua 原子校验版本并写入 SADD/EXPIRE", async () => {
    mockEval
      .mockResolvedValueOnce(["5", "5", 0, []])
      .mockResolvedValueOnce(1);
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:user:list" },
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);

    await guard.canActivate(context);

    // 第 1 次为快照读取，第 2 次为版本校验后的原子回写
    expect(mockEval).toHaveBeenCalledTimes(2);
    const [readScript, readKeys] = mockEval.mock.calls[0] ?? [];
    expect(readScript).toContain("SMEMBERS");
    expect(readKeys).toEqual(["perm:user:2", "perm:ver:2", "perm:ver:global"]);
    const [writeScript, writeKeys, writeArgs] = mockEval.mock.calls[1] ?? [];
    expect(writeScript).toContain("SADD");
    expect(writeScript).toContain("EXPIRE");
    expect(writeKeys).toEqual(["perm:user:2", "perm:ver:2", "perm:ver:global"]);
    expect(writeArgs?.[0]).toBe("5");
    expect(writeArgs?.[1]).toBe("5");
    // TTL 带 ±10% 抖动，避免同一时刻批量写入的权限缓存同时过期
    expect(Number(writeArgs?.[2])).toBeGreaterThanOrEqual(270);
    expect(Number(writeArgs?.[2])).toBeLessThanOrEqual(330);
    const members = writeArgs?.slice(3) ?? [];
    expect(members).toContain("system:user:list");
    expect(members).toContain("__VER__5");
    expect(members).toContain("__GVER__5");
  });

  it("版本在查库期间变化时应跳过旧值回写", async () => {
    mockEval
      .mockResolvedValueOnce(["5", "5", 0, []])
      .mockResolvedValueOnce(0);
    mockPrisma.$queryRaw.mockResolvedValue([
      { permission: "system:user:list" },
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);

    expect(await guard.canActivate(context)).toBe(true);
    expect(mockEval).toHaveBeenCalledTimes(2);
  });

  it("无权限标记与版本匹配时应返回空权限集", async () => {
    mockEval.mockResolvedValueOnce([
      "2",
      "2",
      1,
      ["__NO_PERM__", "__VER__2", "__GVER__2"],
    ]);
    const context = createContext({ id: 2, isAdmin: false, status: 1 }, [
      "system:user:list",
    ]);

    await expect(guard.canActivate(context)).rejects.toThrow(
      "权限不足，无法访问该资源",
    );
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  });
});
