/**
 * @file 鉴权链路 Redis 往返预算测试
 *
 * 回归保护：JwtStrategy 的黑名单/状态版本/状态缓存与 PermissionsGuard 的
 * 版本号/权限集合必须各自合并为一次 Lua 往返（合并前合计 6 次串行 GET/SMEMBERS）。
 */

import { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtStrategy } from "../jwt.strategy";
import { PermissionsGuard } from "../../rbac/permissions.guard";

describe("已认证请求的 Redis 往返预算", () => {
  it("缓存命中时 JwtStrategy 与 PermissionsGuard 合计只发起 2 次 Lua 往返", async () => {
    const roundTripKeys: string[] = [];
    const evalLua = vi.fn(
      async (script: string, keys: string[], _args: Array<string | number>) => {
        roundTripKeys.push(keys[0] ?? "");
        if (script.includes("SMEMBERS")) {
          return [
            "0",
            "0",
            1,
            ["system:user:list", "__VER__0", "__GVER__0"],
          ];
        }
        return [
          0,
          "0",
          '{"status":1,"mustChangePassword":false,"authVersion":0,"isAdmin":false,"v":"0"}',
        ];
      },
    );
    const redis = {
      evalLua,
      get: vi.fn(),
      setMembers: vi.fn(),
    };
    const prisma = {
      sysUser: { findFirst: vi.fn() },
      $queryRaw: vi.fn(),
    };
    const strategy = new JwtStrategy(prisma as any, redis as any);
    const guard = new PermissionsGuard(
      new Reflector(),
      prisma as any,
      redis as any,
    );

    const user = await strategy.validate(
      { headers: { authorization: "Bearer budget-token" } },
      {
        sub: "2",
        username: "tester",
        userType: "admin",
        authVersion: 0,
      } as any,
    );
    expect(user.status).toBe(1);

    const handler = () => {};
    Reflect.defineMetadata("permissions", ["system:user:list"], handler);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => class {},
    } as unknown as ExecutionContext;
    expect(await guard.canActivate(context)).toBe(true);

    expect(evalLua).toHaveBeenCalledTimes(2);
    expect(roundTripKeys).toEqual([
      expect.stringMatching(/^auth:blacklist:/),
      "perm:user:2",
    ]);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.setMembers).not.toHaveBeenCalled();
    expect(prisma.sysUser.findFirst).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
