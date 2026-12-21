/**
 * @file JWT 策略单元测试
 *
 * 测试 JwtStrategy 的 payload 验证逻辑
 *
 * 优化后 validate() 从 JWT payload 读取用户信息，并验证用户状态
 */

import { Logger, UnauthorizedException } from "@nestjs/common";
import * as crypto from "crypto";
import { JwtStrategy } from "../jwt.strategy";
import type { HttpRequestLike } from "../http-context";

/** 模拟请求对象（最小请求接口只需要 headers） */
const mockReq: HttpRequestLike = { headers: {} };

describe("JwtStrategy", () => {
  let strategy: JwtStrategy;
  let mockPrisma: any;
  let mockRedis: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockPrisma = {
      sysUser: {
        findFirst: vi.fn().mockResolvedValue({ status: 1 }),
      },
    };
    const evalMock = vi.fn().mockResolvedValue([0, "0", ""]);
    mockRedis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
      evalLua: evalMock,
      getClient: vi.fn(() => ({ eval: evalMock })),
      _eval: evalMock,
    };
    strategy = new JwtStrategy(mockPrisma as any, mockRedis as any);
  });

  it("应正确定义", () => {
    expect(strategy).toBeDefined();
  });

  it("应正确解析 payload 并返回用户信息", async () => {
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
      isAdmin: false,
      nickname: "Admin",
      deptId: "10",
      roleIds: ["1", "2"],
    } as any;
    const result = await strategy.validate(mockReq, payload);
    expect(result).toEqual({
      id: "1",
      username: "admin",
      nickname: "Admin",
      userType: "admin",
      isAdmin: false,
      deptId: "10",
      roleIds: ["1", "2"],
      status: 1,
      mustChangePassword: false,
    });
  });

  it("超大 BigInt ID 应保持字符串精度", async () => {
    const payload = {
      sub: "9007199254740993",
      username: "admin",
      userType: "admin",
      isAdmin: false,
      nickname: "Admin",
      deptId: "9007199254740995",
      roleIds: ["9007199254740997"],
    } as any;

    const result = await strategy.validate(mockReq, payload);

    expect(result.id).toBe("9007199254740993");
    expect(result.deptId).toBe("9007199254740995");
    expect(result.roleIds).toEqual(["9007199254740997"]);
  });

  it("payload 缺少 sub 时应抛出异常", async () => {
    const payload = { sub: "", username: "", userType: "admin" } as any;
    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("应正确处理 isAdmin 用户", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValue({
      status: 1,
      isAdmin: true,
    });
    const payload = {
      sub: "1",
      username: "superadmin",
      userType: "admin",
      isAdmin: true,
      nickname: "Super",
      deptId: null,
      roleIds: [],
    } as any;
    const result = await strategy.validate(mockReq, payload);
    expect(result.isAdmin).toBe(true);
    expect(result.deptId).toBeNull();
    expect(result.roleIds).toEqual([]);
  });

  it("应正确处理缺少可选字段的 payload", async () => {
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;
    const result = await strategy.validate(mockReq, payload);
    expect(result.id).toBe("1");
    expect(result.nickname).toBe("");
    expect(result.isAdmin).toBe(false);
    expect(result.deptId).toBeNull();
    expect(result.roleIds).toEqual([]);
  });

  it("token 版本落后时应拒绝访问", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValue({
      status: 1,
      mustChangePassword: false,
      authVersion: 1,
    });
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
      authVersion: 0,
    } as any;

    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      "登录状态已失效",
    );
  });

  it("数据库撤销管理员后旧 Token 应立即失去管理员身份", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValue({
      status: 1,
      isAdmin: false,
      authVersion: 0,
    });
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
      isAdmin: true,
    } as any;

    const result = await strategy.validate(mockReq, payload);

    expect(result.isAdmin).toBe(false);
  });

  it("命中用户状态缓存时不应再查询数据库", async () => {
    mockRedis._eval.mockResolvedValueOnce([
      0,
      "0",
      '{"status":1,"mustChangePassword":false,"authVersion":0,"isAdmin":false,"v":"0"}',
    ]);
    const req: HttpRequestLike = {
      headers: { authorization: "Bearer cached-access-token" },
    };
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    const result = await strategy.validate(req, payload);

    expect(result.status).toBe(1);
    expect(mockPrisma.sysUser.findFirst).not.toHaveBeenCalled();
    // 黑名单、状态版本与状态缓存合并为一次 Lua 往返
    expect(mockRedis._eval).toHaveBeenCalledTimes(1);
    expect(mockRedis.get).not.toHaveBeenCalled();
    const [, keys, args] = mockRedis._eval.mock.calls[0] ?? [];
    expect(keys?.[0]).toBe(
      `auth:blacklist:${crypto
        .createHash("sha256")
        .update("cached-access-token")
        .digest("hex")}`,
    );
    expect(args).toEqual(["1"]);
  });

  it("Redis 故障时黑名单检查放行，状态校验回退数据库", async () => {
    const req: HttpRequestLike = {
      headers: { authorization: "Bearer some-access-token" },
    };
    mockRedis._eval.mockRejectedValue(new Error("redis down"));
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    const result = await strategy.validate(req, payload);

    // 可用性优先：Redis 不可用时不能把全部请求打成 401，
    // Access Token 只有 15 分钟有效期，登出后的窗口由它自然收敛。
    expect(result.id).toBe("1");
    expect(mockPrisma.sysUser.findFirst).toHaveBeenCalledTimes(1);
    // 读取失败时不带版本回写，避免把旧状态写回已失效的缓存
    expect(mockRedis._eval).toHaveBeenCalledTimes(1);
  });

  it("Redis 持续故障时合并告警，恢复后记录一条恢复日志", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    warn.mockClear();
    log.mockClear();

    const connectionError = () => {
      const error: NodeJS.ErrnoException = new Error(
        "connect ECONNREFUSED 127.0.0.1:6379",
      );
      error.code = "ECONNREFUSED";
      return error;
    };
    mockRedis._eval.mockRejectedValue(connectionError());
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    for (let i = 0; i < 100; i++) {
      await strategy.validate(mockReq, payload);
    }

    const redisWarns = warn.mock.calls.filter(([message]) =>
      String(message).includes("Redis"),
    );
    expect(redisWarns).toHaveLength(1);

    // Redis 恢复：下一次成功读取应输出一条恢复日志
    mockRedis._eval.mockResolvedValue([0, "0", ""]);
    await strategy.validate(mockReq, payload);

    const recovered = log.mock.calls.filter(([message]) =>
      String(message).includes("Redis 连接已恢复"),
    );
    expect(recovered).toHaveLength(1);
  });

  it("状态缓存为禁用时应拒绝访问", async () => {
    mockRedis._eval.mockResolvedValueOnce([
      0,
      "0",
      '{"status":0,"mustChangePassword":false,"authVersion":0,"isAdmin":false,"v":"0"}',
    ]);
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockPrisma.sysUser.findFirst).not.toHaveBeenCalled();
  });

  it("状态缓存未命中时应查询数据库并回写缓存", async () => {
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    await strategy.validate(mockReq, payload);

    expect(mockPrisma.sysUser.findFirst).toHaveBeenCalledTimes(1);
    // 第 1 次为快照读取，第 2 次为带版本校验的回写
    expect(mockRedis._eval).toHaveBeenCalledTimes(2);
    const [, readKeys, readArgs] = mockRedis._eval.mock.calls[0] ?? [];
    expect(readKeys).toEqual([
      "cache:user:status:1",
      "cache:user:status:ver:1",
      "cache:user:status:1",
    ]);
    expect(readArgs).toEqual(["0"]);
    // 回写走 Lua 校验版本，避免失效后的旧状态被重新写入
    const [writeScript, writeKeys, writeArgs] =
      mockRedis._eval.mock.calls[1] ?? [];
    expect(writeScript).toContain("SET");
    expect(writeKeys).toEqual([
      "cache:user:status:1",
      "cache:user:status:ver:1",
    ]);
    expect(writeArgs?.[0]).toBe("0");
    expect(writeArgs?.[1]).toContain('"status":1');
    // 用户状态缓存 TTL 带 ±10% 抖动，避免同一时刻写入的 key 同时过期
    expect(Number(writeArgs?.[2])).toBeGreaterThanOrEqual(27);
    expect(Number(writeArgs?.[2])).toBeLessThanOrEqual(33);
  });

  it("状态缓存版本已变化时应重新查库", async () => {
    mockRedis._eval.mockResolvedValueOnce([
      0,
      "1",
      '{"status":0,"mustChangePassword":false,"authVersion":0,"isAdmin":false,"v":"0"}',
    ]);
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    const result = await strategy.validate(mockReq, payload);

    expect(result.status).toBe(1);
    expect(mockPrisma.sysUser.findFirst).toHaveBeenCalledTimes(1);
  });

  it("黑名单命中时应拒绝访问且不再查库", async () => {
    const token = "revoked-access-token";
    const req: HttpRequestLike = {
      headers: { authorization: `Bearer ${token}` },
    };
    mockRedis._eval.mockResolvedValueOnce([1, "0", ""]);
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    await expect(strategy.validate(req, payload)).rejects.toThrow("令牌已失效");
    expect(mockPrisma.sysUser.findFirst).not.toHaveBeenCalled();
    const [, keys] = mockRedis._eval.mock.calls[0] ?? [];
    expect(keys?.[0]).toBe(
      `auth:blacklist:${crypto.createHash("sha256").update(token).digest("hex")}`,
    );
  });

  it("状态缓存内容损坏时应回退数据库且不回写", async () => {
    mockRedis._eval.mockResolvedValueOnce([0, "0", "{broken-json"]);
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;

    const result = await strategy.validate(mockReq, payload);

    expect(result.status).toBe(1);
    expect(mockPrisma.sysUser.findFirst).toHaveBeenCalledTimes(1);
    expect(mockRedis._eval).toHaveBeenCalledTimes(1);
  });

  it("用户被禁用时应拒绝访问", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValue({ status: 0 });
    const payload = {
      sub: "1",
      username: "admin",
      userType: "admin",
    } as any;
    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("用户不存在时应拒绝访问", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValue(null);
    const payload = {
      sub: "999",
      username: "ghost",
      userType: "admin",
    } as any;
    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("Refresh Token 不应作为 Access Token 使用", async () => {
    const payload = {
      sub: "1",
      jti: "refresh-session",
      tokenType: "refresh",
    } as any;

    await expect(strategy.validate(mockReq, payload)).rejects.toThrow(
      "无效的令牌",
    );
    expect(mockPrisma.sysUser.findFirst).not.toHaveBeenCalled();
  });
});
