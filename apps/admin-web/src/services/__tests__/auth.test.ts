import { describe, it, expect, vi, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@test/mocks/server";
import { login, refreshToken, logout, getCurrentUser } from "../auth";

const BASE = "/api";

describe("auth service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("login", () => {
    it("应发送 POST 请求到 /auth/login 并返回 accessToken", async () => {
      server.use(
        http.post(`${BASE}/auth/login`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { accessToken: "test-token-123" },
          });
        }),
      );

      const result = await login({ username: "admin", password: "admin123" });
      expect(result).toEqual({ accessToken: "test-token-123" });
    });

    it("登录失败时应抛出错误", async () => {
      server.use(
        http.post(`${BASE}/auth/login`, () => {
          return HttpResponse.json(
            { code: 401, message: "用户名或密码错误", data: null },
            { status: 401 },
          );
        }),
      );

      await expect(
        login({ username: "admin", password: "wrong" }),
      ).rejects.toThrow();
    });
  });

  describe("refreshToken", () => {
    it("应发送 POST 请求到 /auth/refresh 并返回新 token", async () => {
      server.use(
        http.post(`${BASE}/auth/refresh`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { accessToken: "refreshed-token" },
          });
        }),
      );

      const result = await refreshToken();
      expect(result).toEqual({ accessToken: "refreshed-token" });
    });

    it("应通过跨标签页 Web Lock 串行化刷新", async () => {
      server.use(
        http.post(`${BASE}/auth/refresh`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { accessToken: "locked-token" },
          });
        }),
      );

      const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
      const request = vi.fn(
        async (
          _name: string,
          _options: { signal: AbortSignal },
          task: () => Promise<unknown>,
        ) => task(),
      );
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: { request },
      });

      try {
        await refreshToken();
        expect(request).toHaveBeenCalledWith(
          "uniplate-auth-refresh",
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
          expect.any(Function),
        );
      } finally {
        if (originalLocks) {
          Object.defineProperty(navigator, "locks", originalLocks);
        } else {
          Reflect.deleteProperty(navigator, "locks");
        }
      }
    });
  });

  describe("getCurrentUser", () => {
    it("应发送 GET 请求到 /auth/me 并返回用户信息", async () => {
      const mockUser = {
        id: "1",
        username: "admin",
        nickname: "管理员",
        roles: ["admin"],
        permissions: ["*:*:*"],
      };

      server.use(
        http.get(`${BASE}/auth/me`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: mockUser,
          });
        }),
      );

      const result = await getCurrentUser();
      expect(result).toEqual(mockUser);
    });
  });

  describe("logout", () => {
    it("应发送 POST 请求到 /auth/logout", async () => {
      server.use(
        http.post(`${BASE}/auth/logout`, () => {
          return HttpResponse.json({ code: 0, message: "ok", data: null });
        }),
      );

      const result = await logout();
      expect(result).toBeNull();
    });
  });
});
