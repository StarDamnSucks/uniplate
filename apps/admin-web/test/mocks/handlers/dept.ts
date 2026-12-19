import { http, HttpResponse } from "msw";
import { mockDepts } from "../../fixtures";

const BASE = "/api";

interface FixtureDept {
  id: string;
  deptName: string;
  parentId: string;
  orderNum: number;
  leader?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  status: number;
  createTime: string;
  updateTime: string;
  children?: FixtureDept[] | undefined;
}

/** 将前端 fixture 映射为后端 DeptResponse 字段名 */
function toDeptResponse(dept: FixtureDept): Record<string, unknown> {
  return {
    deptId: dept.id,
    deptName: dept.deptName,
    parentId: dept.parentId,
    orderNum: dept.orderNum,
    leaderName: dept.leader,
    phone: dept.phone,
    email: dept.email,
    status: dept.status,
    createTime: dept.createTime,
    updateTime: dept.updateTime,
    children: dept.children?.map(toDeptResponse) ?? [],
  };
}

export const deptHandlers = [
  http.get(`${BASE}/sys-depts/options`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockDepts.map(toDeptResponse),
    });
  }),

  http.get(`${BASE}/sys-depts`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockDepts.map(toDeptResponse),
    });
  }),

  http.post(`${BASE}/sys-depts`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: {
        deptId: "99",
        ...body,
        createTime: new Date().toISOString(),
        updateTime: new Date().toISOString(),
        children: [],
      },
    });
  }),

  http.patch(`${BASE}/sys-depts/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { deptId: String(params["id"]), ...body },
    });
  }),

  http.delete(`${BASE}/sys-depts/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),
];
