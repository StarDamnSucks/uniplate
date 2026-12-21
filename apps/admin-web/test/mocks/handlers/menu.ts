import { http, HttpResponse } from "msw";
import { mockMenus } from "../../fixtures";

const BASE = "/api";

export const menuHandlers = [
  http.get(`${BASE}/sys-menus`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockMenus,
    });
  }),

  http.get(`${BASE}/sys-menus/tree`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockMenus,
    });
  }),

  http.post(`${BASE}/sys-menus`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: {
        menuId: "99",
        ...body,
        children: [],
        createTime: new Date().toISOString(),
        updateTime: new Date().toISOString(),
      },
    });
  }),

  http.patch(`${BASE}/sys-menus/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { menuId: String(params["id"]), ...body },
    });
  }),

  http.delete(`${BASE}/sys-menus/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),
];
