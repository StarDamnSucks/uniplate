import { http, HttpResponse } from "msw";
import { mockCurrentUser, mockAccessToken } from "../../fixtures";

const BASE = "/api";

export const authHandlers = [
  http.post(`${BASE}/auth/login`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { accessToken: mockAccessToken },
    });
  }),

  http.post(`${BASE}/auth/refresh`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: { accessToken: "refreshed-token" },
    });
  }),

  http.post(`${BASE}/auth/logout`, () => {
    return HttpResponse.json({ code: 0, message: "ok", data: null });
  }),

  http.get(`${BASE}/auth/me`, () => {
    return HttpResponse.json({
      code: 0,
      message: "ok",
      data: mockCurrentUser,
    });
  }),
];
