import { describe, it, expect, vi, beforeEach } from "vitest";
import { http, HttpResponse } from "msw";
import { itemAt } from "@test/array";
import { server } from "@test/mocks/server";
import {
  getAllMenus,
  getMenuTree,
  createMenu,
  updateMenu,
  deleteMenu,
} from "../menu";
import {
  getDeptList,
  getDeptOptions,
  createDept,
  updateDept,
  deleteDept,
} from "../dept";
import {
  getOperationLogs,
  getOperationLogDetail,
  getLoginLogs,
  deleteOperationLog,
  deleteLoginLog,
  batchDeleteOperationLogs,
  batchDeleteLoginLogs,
  getLogCleanupTask,
} from "../log";
import {
  getRoles,
  getRoleOptions,
  createRole,
  updateRole,
  deleteRole,
  getRoleMenus,
  assignRoleMenus,
} from "../role";

const BASE = "/api";

describe("menu service", () => {
  beforeEach(() => vi.clearAllMocks());

  it("getMenuTree 应返回菜单树", async () => {
    server.use(
      http.get(`${BASE}/sys-menus/tree`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [{ menuId: "1", menuName: "系统管理", children: [] }],
        });
      }),
    );
    const result = await getMenuTree();
    expect(result).toHaveLength(1);
    expect(itemAt(result, 0).menuName).toBe("系统管理");
  });

  it("getAllMenus 应查询管理用全量菜单树", async () => {
    server.use(
      http.get(`${BASE}/sys-menus`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [
            {
              menuId: "1",
              menuName: "按钮",
              menuType: 2,
              status: 0,
              children: [],
            },
          ],
        });
      }),
    );
    const result = await getAllMenus();
    expect(result).toHaveLength(1);
    expect(itemAt(result, 0).menuType).toBe(2);
    expect(itemAt(result, 0).status).toBe(0);
  });

  it("createMenu 应发送 POST 请求", async () => {
    server.use(
      http.post(`${BASE}/sys-menus`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { menuId: "99", menuName: "新菜单" },
        });
      }),
    );
    const result = await createMenu({ menuName: "新菜单" });
    expect(result.menuId).toBe("99");
  });

  it("createMenu 传入幂等键时应发送 Idempotency-Key 请求头", async () => {
    let receivedKey: string | null = null;
    server.use(
      http.post(`${BASE}/sys-menus`, ({ request }) => {
        receivedKey = request.headers.get("Idempotency-Key");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { menuId: "99", menuName: "新菜单" },
        });
      }),
    );
    await createMenu({ menuName: "新菜单" }, "idem-menu-1");
    expect(receivedKey).toBe("idem-menu-1");
  });

  it("updateMenu 应发送 PATCH 请求", async () => {
    server.use(
      http.patch(`${BASE}/sys-menus/1`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { menuId: "1", menuName: "更新后" },
        });
      }),
    );
    const result = await updateMenu("1", { menuName: "更新后" });
    expect(result.menuName).toBe("更新后");
  });

  it("deleteMenu 应发送 DELETE 请求", async () => {
    server.use(
      http.delete(`${BASE}/sys-menus/1`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: null });
      }),
    );
    const result = await deleteMenu("1");
    expect(result).toBeNull();
  });
});

describe("dept service", () => {
  beforeEach(() => vi.clearAllMocks());

  it("getDeptList 应返回部门树", async () => {
    server.use(
      http.get(`${BASE}/sys-depts`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [
            {
              deptId: "1",
              deptName: "总公司",
              parentId: "0",
              children: [],
            },
          ],
        });
      }),
    );
    const result = await getDeptList();
    expect(result).toHaveLength(1);
  });

  it("getDeptOptions 应请求轻量选项接口", async () => {
    server.use(
      http.get(`${BASE}/sys-depts/options`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [
            {
              deptId: "1",
              deptName: "总公司",
              parentId: "0",
              children: [],
            },
          ],
        });
      }),
    );
    const result = await getDeptOptions();
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      id: "1",
      deptName: "总公司",
      parentId: "0",
    });
  });

  it("createDept 应发送 POST 请求", async () => {
    server.use(
      http.post(`${BASE}/sys-depts`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { deptId: "99", deptName: "新部门" },
        });
      }),
    );
    const result = await createDept({ deptName: "新部门" });
    expect(result.id).toBe("99");
  });
});

describe("log service", () => {
  beforeEach(() => vi.clearAllMocks());

  it("getOperationLogs 应返回分页操作日志", async () => {
    server.use(
      http.get(`${BASE}/sys-logs/operations`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            rows: [{ operationId: "1", title: "登录" }],
            total: 1,
            pageNum: 1,
            pageSize: 10,
          },
        });
      }),
    );
    const result = await getOperationLogs({ pageNum: 1, pageSize: 10 });
    expect(result.rows).toHaveLength(1);
  });

  it("getOperationLogDetail 应返回完整日志", async () => {
    server.use(
      http.get(`${BASE}/sys-logs/operations/1`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            operationId: "1",
            requestModule: "用户管理",
            operationParam: '{"username":"admin"}',
            operationResult: '{"code":0}',
            errorStack: "boom",
          },
        });
      }),
    );

    const result = await getOperationLogDetail("1");

    expect(result.id).toBe("1");
    expect(result.operParam).toBe('{"username":"admin"}');
    expect(result.jsonResult).toBe('{"code":0}');
    expect(result.errorMsg).toBe("boom");
  });

  it("getLoginLogs 应返回分页登录日志", async () => {
    server.use(
      http.get(`${BASE}/sys-logs/logins`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            rows: [{ infoId: "1", username: "admin" }],
            total: 1,
            pageNum: 1,
            pageSize: 10,
          },
        });
      }),
    );
    const result = await getLoginLogs({ pageNum: 1, pageSize: 10 });
    expect(result.rows).toHaveLength(1);
  });

  it("deleteOperationLog 应发送 DELETE 请求", async () => {
    server.use(
      http.delete(`${BASE}/sys-logs/operations/1`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: null });
      }),
    );
    const result = await deleteOperationLog("1");
    expect(result).toBeNull();
  });

  it("deleteLoginLog 应发送 DELETE 请求", async () => {
    server.use(
      http.delete(`${BASE}/sys-logs/logins/1`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: null });
      }),
    );
    const result = await deleteLoginLog("1");
    expect(result).toBeNull();
  });

  it("操作日志批量清理应发送本地零点 ISO 时刻", async () => {
    let beforeDate: string | null = null;
    server.use(
      http.delete(`${BASE}/sys-logs/operations/batch`, ({ request }) => {
        beforeDate = new URL(request.url).searchParams.get("beforeDate");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { taskId: "task-op-1" },
        });
      }),
    );

    const result = await batchDeleteOperationLogs("2026-11-01");

    expect(beforeDate).toBe(new Date("2026-11-01T00:00:00").toISOString());
    expect(result).toEqual({ taskId: "task-op-1" });
  });

  it("登录日志批量清理应发送本地零点 ISO 时刻", async () => {
    let beforeDate: string | null = null;
    server.use(
      http.delete(`${BASE}/sys-logs/logins/batch`, ({ request }) => {
        beforeDate = new URL(request.url).searchParams.get("beforeDate");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { taskId: "task-login-1" },
        });
      }),
    );

    const result = await batchDeleteLoginLogs("2026-11-01");

    expect(beforeDate).toBe(new Date("2026-11-01T00:00:00").toISOString());
    expect(result).toEqual({ taskId: "task-login-1" });
  });

  it("getLogCleanupTask 应查询任务状态并透传返回", async () => {
    const payload = {
      taskId: "task-1",
      domain: "operation",
      status: "completed",
      deleted: 12,
      truncated: false,
      conflicted: false,
      error: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      startedAt: "2026-12-01T00:00:00.100Z",
      finishedAt: "2026-12-01T00:00:01.000Z",
    };
    server.use(
      http.get(`${BASE}/sys-logs/cleanup-tasks/task-1`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: payload });
      }),
    );

    await expect(getLogCleanupTask("task-1")).resolves.toEqual(payload);
  });
});

describe("role service", () => {
  it("getRoleOptions 应请求轻量选项接口", async () => {
    server.use(
      http.get(`${BASE}/sys-roles/options`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [{ roleId: "1", roleName: "超级管理员" }],
        });
      }),
    );
    const result = await getRoleOptions();
    expect(itemAt(result, 0).roleName).toBe("超级管理员");
  });

  beforeEach(() => vi.clearAllMocks());

  it("getRoles 应返回分页角色列表", async () => {
    server.use(
      http.get(`${BASE}/sys-roles`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            rows: [{ roleId: "1", roleName: "管理员" }],
            total: 1,
            pageNum: 1,
            pageSize: 10,
          },
        });
      }),
    );
    const result = await getRoles({ pageNum: 1, pageSize: 10 });
    expect(result.rows).toHaveLength(1);
    expect(itemAt(result.rows, 0).roleName).toBe("管理员");
  });

  it("createRole 应发送 POST 请求并返回创建的角色", async () => {
    server.use(
      http.post(`${BASE}/sys-roles`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { roleId: "99", roleName: "新角色" },
        });
      }),
    );
    const result = await createRole({ roleName: "新角色", roleKey: "new" });
    expect(result.id).toBe("99");
  });

  it("createRole 传入幂等键时应发送 Idempotency-Key 请求头", async () => {
    let receivedKey: string | null = null;
    server.use(
      http.post(`${BASE}/sys-roles`, ({ request }) => {
        receivedKey = request.headers.get("Idempotency-Key");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { roleId: "99", roleName: "新角色" },
        });
      }),
    );
    await createRole({ roleName: "新角色", roleKey: "new" }, "idem-role-1");
    expect(receivedKey).toBe("idem-role-1");
  });

  it("updateRole 应发送 PATCH 请求", async () => {
    server.use(
      http.patch(`${BASE}/sys-roles/1`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { roleId: "1", roleName: "更新后" },
        });
      }),
    );
    const result = await updateRole("1", { roleName: "更新后" });
    expect(result.roleName).toBe("更新后");
  });

  it("deleteRole 应发送 DELETE 请求", async () => {
    server.use(
      http.delete(`${BASE}/sys-roles/1`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: null });
      }),
    );
    const result = await deleteRole("1");
    expect(result).toBeNull();
  });

  it("getRoleMenus 应返回菜单ID列表", async () => {
    server.use(
      http.get(`${BASE}/sys-roles/1/menus`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: [1, 2, 3],
        });
      }),
    );
    const result = await getRoleMenus("1");
    expect(result).toEqual([1, 2, 3]);
  });

  it("assignRoleMenus 应发送 PUT 请求", async () => {
    server.use(
      http.put(`${BASE}/sys-roles/1/menus`, () => {
        return HttpResponse.json({ code: 0, message: "ok", data: null });
      }),
    );
    const result = await assignRoleMenus("1", ["1", "2", "3"]);
    expect(result).toBeNull();
  });
});

// ─── 错误场景测试 ────────────────────────────────────────────

describe("service error handling", () => {
  beforeEach(() => vi.clearAllMocks());

  it("API 返回业务错误码时应抛出异常", async () => {
    server.use(
      http.get(`${BASE}/sys-depts`, () => {
        return HttpResponse.json(
          { code: 500, message: "服务器内部错误", data: null },
          { status: 500 },
        );
      }),
    );
    await expect(getDeptList()).rejects.toThrow();
  });

  it("网络错误时应抛出异常", async () => {
    server.use(
      http.get(`${BASE}/sys-depts`, () => {
        return HttpResponse.error();
      }),
    );
    await expect(getDeptList()).rejects.toThrow();
  });

  it("删除不存在的资源应返回 404", async () => {
    server.use(
      http.delete(`${BASE}/sys-depts/999`, () => {
        return HttpResponse.json(
          { code: 404, message: "部门不存在", data: null },
          { status: 404 },
        );
      }),
    );
    await expect(deleteDept("999")).rejects.toThrow();
  });
});
