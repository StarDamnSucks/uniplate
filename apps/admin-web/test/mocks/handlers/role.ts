import { http, HttpResponse } from "msw";
import { mockRoles } from "../../fixtures";

const BASE = "/api";

export const roleHandlers = [
  http.get(`${BASE}/sys-roles/options`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockRoles.map((role) => ({
        roleId: role.id,
        roleName: role.roleName,
        roleKey: role.roleKey,
      })),
    });
  }),

  http.get(`${BASE}/sys-roles`, ({ request }) => {
    const url = new URL(request.url);
    const pageNum = Number(url.searchParams.get("pageNum") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 12);
    const start = (pageNum - 1) * pageSize;
    const rows = mockRoles.slice(start, start + pageSize);
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { rows, total: mockRoles.length, pageNum, pageSize },
    });
  }),

  http.post(`${BASE}/sys-roles`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: {
        id: "99",
        ...body,
        createTime: new Date().toISOString(),
        updateTime: new Date().toISOString(),
      },
    });
  }),

  http.patch(`${BASE}/sys-roles/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { id: String(params["id"]), ...body },
    });
  }),

  http.delete(`${BASE}/sys-roles/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),

  http.get(`${BASE}/sys-roles/:id/depts`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: [] });
  }),

  http.get(`${BASE}/sys-roles/:id/menus`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: [1, 2],
    });
  }),

  http.put(`${BASE}/sys-roles/:id/menus`, async ({ params, request }) => {
    const body = (await request.json()) as { menuIds: number[] };
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { roleId: String(params["id"]), menuIds: body.menuIds },
    });
  }),
];
