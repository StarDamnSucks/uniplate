import { http, HttpResponse } from "msw";
import { mockUsers } from "../../fixtures";

const BASE = "/api";

export const userHandlers = [
  http.get(`${BASE}/sys-users`, ({ request }) => {
    const url = new URL(request.url);
    const pageNum = Number(url.searchParams.get("pageNum") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    const start = (pageNum - 1) * pageSize;
    const rows = mockUsers.slice(start, start + pageSize);
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { rows, total: mockUsers.length, pageNum, pageSize },
    });
  }),

  http.post(`${BASE}/sys-users`, async ({ request }) => {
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

  http.patch(`${BASE}/sys-users/batch/status`, async ({ request }) => {
    const body = (await request.json()) as { ids: number[] };
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { count: body.ids.length },
    });
  }),

  http.patch(`${BASE}/sys-users/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { id: String(params["id"]), ...body },
    });
  }),

  http.delete(`${BASE}/sys-users/batch`, async ({ request }) => {
    const body = (await request.json()) as { ids: number[] };
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { count: body.ids.length },
    });
  }),

  http.delete(`${BASE}/sys-users/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),
];
