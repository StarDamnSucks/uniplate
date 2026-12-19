import { describe, it, expect, vi, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { itemAt } from "@test/array";
import { server } from "@test/mocks/server";
import {
  getRoles,
  createRole,
  updateRole,
  deleteRole,
  getRoleMenus,
  assignRoleMenus,
} from "../role";

const BASE = "/api";

describe("role service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getRoles", () => {
    it("应返回分页角色列表", async () => {
      server.use(
        http.get(`${BASE}/sys-roles`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: {
              rows: [
                {
                  roleId: "1",
                  roleName: "管理员",
                  roleKey: "admin",
                  status: 1,
                },
              ],
              total: 1,
              pageNum: 1,
              pageSize: 12,
            },
          });
        }),
      );

      const result = await getRoles({ pageNum: 1, pageSize: 12 });
      expect(result.rows).toHaveLength(1);
      expect(itemAt(result.rows, 0).roleName).toBe("管理员");
    });
  });

  describe("createRole", () => {
    it("应发送 POST 请求并返回创建的角色", async () => {
      server.use(
        http.post(`${BASE}/sys-roles`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { roleId: "99", roleName: "新角色", roleKey: "new" },
          });
        }),
      );

      const result = await createRole({
        roleName: "新角色",
        roleKey: "new",
      });
      expect(result.id).toBe("99");
    });
  });

  describe("updateRole", () => {
    it("应发送 PATCH 请求", async () => {
      server.use(
        http.patch(`${BASE}/sys-roles/1`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { roleId: "1", roleName: "更新后的角色" },
          });
        }),
      );

      const result = await updateRole("1", { roleName: "更新后的角色" });
      expect(result.roleName).toBe("更新后的角色");
    });
  });

  describe("deleteRole", () => {
    it("应发送 DELETE 请求", async () => {
      server.use(
        http.delete(`${BASE}/sys-roles/1`, () => {
          return HttpResponse.json({ code: 0, message: "ok", data: null });
        }),
      );

      const result = await deleteRole("1");
      expect(result).toBeNull();
    });
  });

  describe("getRoleMenus", () => {
    it("应返回角色关联的菜单ID列表", async () => {
      server.use(
        http.get(`${BASE}/sys-roles/1/menus`, () => {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: ["10", "20", "30"],
          });
        }),
      );

      const result = await getRoleMenus("1");
      expect(result).toEqual(["10", "20", "30"]);
    });
  });

  describe("assignRoleMenus", () => {
    it("应发送 PUT 请求分配菜单", async () => {
      server.use(
        http.put(`${BASE}/sys-roles/1/menus`, () => {
          return HttpResponse.json({ code: 0, message: "ok", data: null });
        }),
      );

      const result = await assignRoleMenus("1", ["10", "20", "30"]);
      expect(result).toBeNull();
    });
  });
});
