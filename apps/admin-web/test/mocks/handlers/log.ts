import { http, HttpResponse } from "msw";
import { mockOperationLogs, mockLoginLogs } from "../../fixtures";

const BASE = "/api";

export const logHandlers = [
  // ─── 操作日志 ──────────────────────────────────────────────
  http.get(`${BASE}/sys-logs/operations`, ({ request }) => {
    const url = new URL(request.url);
    const pageNum = Number(url.searchParams.get("pageNum") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    const start = (pageNum - 1) * pageSize;
    const rows = mockOperationLogs
      .slice(start, start + pageSize)
      .map(({ operationParam, operationResult, errorStack, ...summary }) => {
        void operationParam;
        void operationResult;
        void errorStack;
        return summary;
      });
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { rows, total: mockOperationLogs.length, pageNum, pageSize },
    });
  }),

  http.get(`${BASE}/sys-logs/operations/:id`, ({ params }) => {
    const detail = mockOperationLogs.find(
      (item) => item.operationId === String(params["id"]),
    );
    if (!detail) {
      return HttpResponse.json(
        { code: 404, message: "操作日志不存在", data: null },
        { status: 404 },
      );
    }
    return HttpResponse.json({ code: 0, message: "ok", data: detail });
  }),

  http.delete(`${BASE}/sys-logs/operations/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),

  http.delete(`${BASE}/sys-logs/operations/batch`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),

  // ─── 登录日志 ──────────────────────────────────────────────
  http.get(`${BASE}/sys-logs/logins`, ({ request }) => {
    const url = new URL(request.url);
    const pageNum = Number(url.searchParams.get("pageNum") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    const start = (pageNum - 1) * pageSize;
    const rows = mockLoginLogs.slice(start, start + pageSize);
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { rows, total: mockLoginLogs.length, pageNum, pageSize },
    });
  }),

  http.delete(`${BASE}/sys-logs/logins/:id`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),

  http.delete(`${BASE}/sys-logs/logins/batch`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),
];
