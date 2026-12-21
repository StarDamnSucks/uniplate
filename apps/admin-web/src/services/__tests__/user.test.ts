import { describe, it, expect, vi, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "@test/mocks/server";
import {
  getUsers,
  createUser,
  updateUser,
  resetUserPassword,
  deleteUser,
} from "../user";

const BASE = "/api";

describe("user service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getUsers", () => {
    it("应返回分页用户列表", async () => {
      const mockResponse = {
        rows: [
          { userId: "1", username: "admin", nickname: "管理员", status: 1 },
          { userId: "2", username: "user1", nickname: "用户1", status: 1 },
        ],
        total: 2,
        pageNum: 1,
        pageSize: 10,
      };

      server.use(
        http.get(`${BASE}/sys-users`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: mockResponse,
          });
        }),
      );

      const result = await getUsers({ pageNum: 1, pageSize: 10 });
      expect(result.rows).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it("应支持按用户名筛选", async () => {
      let receivedParams: URLSearchParams | undefined;

      server.use(
        http.get(`${BASE}/sys-users`, ({ request }) => {
          receivedParams = new URL(request.url).searchParams;
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { rows: [], total: 0, pageNum: 1, pageSize: 10 },
          });
        }),
      );

      await getUsers({ username: "admin" });
      expect(receivedParams?.get("username")).toBe("admin");
    });
  });

  describe("createUser", () => {
    it("应发送 POST 请求并返回创建的用户", async () => {
      server.use(
        http.post(`${BASE}/sys-users`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { userId: "99", username: "newuser", nickname: "新用户" },
          });
        }),
      );

      const result = await createUser({
        username: "newuser",
        nickname: "新用户",
        password: "pass123",
      });
      expect(result.id).toBe("99");
    });

    it("传入幂等键时应发送 Idempotency-Key 请求头", async () => {
      let receivedKey: string | null = null;
      server.use(
        http.post(`${BASE}/sys-users`, ({ request }) => {
          receivedKey = request.headers.get("Idempotency-Key");
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { userId: "99", username: "newuser" },
          });
        }),
      );

      await createUser(
        { username: "newuser", nickname: "新用户", password: "pass123" },
        "idem-user-1",
      );

      expect(receivedKey).toBe("idem-user-1");
    });

    it("未传幂等键时不应发送 Idempotency-Key 请求头", async () => {
      let receivedKey: string | null = "unset";
      server.use(
        http.post(`${BASE}/sys-users`, ({ request }) => {
          receivedKey = request.headers.get("Idempotency-Key");
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { userId: "99", username: "newuser" },
          });
        }),
      );

      await createUser({
        username: "newuser",
        nickname: "新用户",
        password: "pass123",
      });

      expect(receivedKey).toBeNull();
    });
  });

  describe("updateUser", () => {
    it("应发送 PATCH 请求并返回更新后的用户", async () => {
      server.use(
        http.patch(`${BASE}/sys-users/1`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { userId: "1", nickname: "更新后的名称" },
          });
        }),
      );

      const result = await updateUser("1", { nickname: "更新后的名称" });
      expect(result.nickname).toBe("更新后的名称");
    });
  });

  describe("resetUserPassword", () => {
    it("应调用独立的重置密码接口", async () => {
      let receivedBody: unknown;
      server.use(
        http.patch(`${BASE}/sys-users/2/password`, async ({ request }) => {
          receivedBody = await request.json();
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { success: true },
          });
        }),
      );

      const result = await resetUserPassword("2", { password: "Newpass123" });

      expect(receivedBody).toEqual({ password: "Newpass123" });
      expect(result).toEqual({ success: true });
    });
  });

  describe("deleteUser", () => {
    it("应发送 DELETE 请求", async () => {
      server.use(
        http.delete(`${BASE}/sys-users/1`, () => {
          return HttpResponse.json({ code: 0, message: "ok", data: null });
        }),
      );

      const result = await deleteUser("1");
      expect(result).toBeNull();
    });
  });
});
