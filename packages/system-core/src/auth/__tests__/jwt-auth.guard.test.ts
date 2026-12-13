/**
 * @file JWT 认证守卫单元测试
 *
 * 测试 JwtAuthGuard 的认证逻辑：
 * - @Public() 装饰器支持：标记的接口跳过认证
 * - handleRequest 自定义逻辑：统一错误消息
 * - Reflector 调用验证
 */

import { JwtAuthGuard } from "../jwt-auth.guard";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../public.decorator";
import { UnauthorizedException } from "@nestjs/common";
import { ExecutionContext } from "@nestjs/common";

describe("JwtAuthGuard", () => {
  let guard: JwtAuthGuard;
  let mockReflector: { getAllAndOverride: ReturnType<typeof vi.fn> };
  let mockContext: ExecutionContext;

  beforeEach(() => {
    mockReflector = { getAllAndOverride: vi.fn() };
    guard = new JwtAuthGuard(mockReflector as any);
    mockContext = {
      getHandler: vi.fn(),
      getClass: vi.fn(),
      switchToHttp: vi.fn().mockReturnValue({
        getRequest: vi.fn().mockReturnValue({}),
        getResponse: vi.fn().mockReturnValue({}),
      }),
    } as any;
  });

  describe("@Public() 装饰器支持", () => {
    it("标记 @Public() 的接口应跳过认证", () => {
      mockReflector.getAllAndOverride.mockReturnValue(true);

      const result = guard.canActivate(mockContext);

      expect(result).toBe(true);
      expect(mockReflector.getAllAndOverride).toHaveBeenCalledWith(
        IS_PUBLIC_KEY,
        [mockContext.getHandler(), mockContext.getClass()],
      );
    });

    it("未标记 @Public() 的接口应调用父类 canActivate", async () => {
      mockReflector.getAllAndOverride.mockReturnValue(false);

      // AuthGuard('jwt') 内部依赖 passport 策略，单元测试中未配置 passport，
      // 因此 super.canActivate() 返回的 Promise 会 reject。
      // 调用 canActivate 触发执行后 catch 掉预期错误，再验证 Reflector 被正确调用。
      await Promise.resolve(guard.canActivate(mockContext)).catch(() => {
        // 忽略 passport 未配置导致的异常，这是预期行为
      });

      expect(mockReflector.getAllAndOverride).toHaveBeenCalledWith(
        IS_PUBLIC_KEY,
        [mockContext.getHandler(), mockContext.getClass()],
      );
    });
  });

  describe("handleRequest", () => {
    it("用户为空时应抛出 UnauthorizedException 并返回统一错误消息", () => {
      expect(() => (guard as any).handleRequest(null, undefined, null)).toThrow(
        UnauthorizedException,
      );
      expect(() => (guard as any).handleRequest(null, undefined, null)).toThrow(
        "认证失败，请重新登录",
      );
    });

    it("用户存在时应返回用户对象", () => {
      const user = { id: 1, username: "admin" };

      const result = (guard as any).handleRequest(null, user, null);

      expect(result).toEqual(user);
    });

    it("应传递原有认证错误", () => {
      const err = new Error("jwt expired");

      expect(() => (guard as any).handleRequest(err, null, null)).toThrow(err);
    });

    it("应优先抛出原始错误而非 UnauthorizedException", () => {
      const err = new Error("invalid token");

      try {
        (guard as any).handleRequest(err, null, null);
      } catch (e) {
        expect(e).toBe(err);
        expect(e).not.toBeInstanceOf(UnauthorizedException);
      }
    });
  });
});
