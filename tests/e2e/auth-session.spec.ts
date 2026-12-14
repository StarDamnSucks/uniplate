import {
  type APIRequestContext,
  request as playwrightRequest,
} from "@playwright/test";

import { test, expect } from "./fixtures/base";
import {
  apiCreateUser,
  apiDeleteUser,
  apiLogin,
  apiResetUserPassword,
  authHeaders,
} from "./helpers/api";
import { uniqueId } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

const PASSWORD = "Str0ngPass123";
const NEW_PASSWORD = "NewStrongPass456";

/** 从 APIRequestContext 的 Cookie 中读取 csrf_token */
async function getCsrfToken(context: APIRequestContext): Promise<string> {
  const state = await context.storageState();
  return (
    state.cookies.find((cookie) => cookie.name === "csrf_token")?.value ?? ""
  );
}

test.describe("认证会话与密码生命周期", () => {
  test(
    "登出后 access token 与 refresh token 均失效",
    { tag: ["@auth", "@critical"] },
    async ({ request }) => {
      const adminToken = await apiLogin(request);
      const username = uniqueId("logout");
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "登出测试用户",
        password: PASSWORD,
      });

      try {
        // 使用专用账号，避免把共享 admin token 加入黑名单影响其他用例
        const token = await apiLogin(request, username, PASSWORD);
        const meBefore = await request.get(`${E2E_API_URL}/auth/me`, {
          headers: authHeaders(token),
        });
        expect(meBefore.status()).toBe(200);

        const csrf = await getCsrfToken(request);
        const logout = await request.post(`${E2E_API_URL}/auth/logout`, {
          headers: {
            ...authHeaders(token),
            "X-CSRF-Token": csrf,
          },
        });
        expect(logout.status()).toBe(200);

        const meAfter = await request.get(`${E2E_API_URL}/auth/me`, {
          headers: authHeaders(token),
        });
        expect(meAfter.status()).toBe(401);

        const refreshAfter = await request.post(
          `${E2E_API_URL}/auth/refresh`,
          { headers: { "X-CSRF-Token": csrf } },
        );
        expect(refreshAfter.status()).toBe(401);
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );

  test(
    "refresh 接口校验 double-submit CSRF token",
    { tag: ["@auth", "@security"] },
    async ({ request }) => {
      const adminToken = await apiLogin(request);
      const username = uniqueId("csrf");
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "CSRF 测试用户",
        password: PASSWORD,
      });

      try {
        await apiLogin(request, username, PASSWORD);
        const csrf = await getCsrfToken(request);
        expect(csrf).not.toBe("");

        const missing = await request.post(`${E2E_API_URL}/auth/refresh`);
        expect(missing.status()).toBe(401);

        const wrong = await request.post(`${E2E_API_URL}/auth/refresh`, {
          headers: { "X-CSRF-Token": "wrong-token" },
        });
        expect(wrong.status()).toBe(401);

        const valid = await request.post(`${E2E_API_URL}/auth/refresh`, {
          headers: { "X-CSRF-Token": csrf },
        });
        expect(valid.status()).toBe(200);
        const body = await valid.json();
        expect(body.data.accessToken).toBeTruthy();
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );

  test(
    "单会话策略：另一处登录后旧 refresh 失效",
    { tag: ["@auth", "@security"] },
    async ({ request }) => {
      const adminToken = await apiLogin(request);
      const username = uniqueId("session");
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "单会话测试用户",
        password: PASSWORD,
      });
      const secondContext = await playwrightRequest.newContext({
        baseURL: E2E_API_URL,
      });

      try {
        // 会话 A 先登录
        const loginA = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: PASSWORD },
        });
        expect(loginA.status()).toBe(200);
        const csrfA = await getCsrfToken(request);
        const refreshA = await request.post(`${E2E_API_URL}/auth/refresh`, {
          headers: { "X-CSRF-Token": csrfA },
        });
        expect(refreshA.status()).toBe(200);

        // 会话 B 再登录，应使 A 的 refresh 失效
        const loginB = await secondContext.post("/auth/login", {
          data: { username, password: PASSWORD },
        });
        expect(loginB.status()).toBe(200);

        const csrfA2 = await getCsrfToken(request);
        const refreshA2 = await request.post(`${E2E_API_URL}/auth/refresh`, {
          headers: { "X-CSRF-Token": csrfA2 },
        });
        expect(refreshA2.status()).toBe(401);

        const csrfB = await getCsrfToken(secondContext);
        const refreshB = await secondContext.post("/auth/refresh", {
          headers: { "X-CSRF-Token": csrfB },
        });
        expect(refreshB.status()).toBe(200);
      } finally {
        await secondContext.dispose();
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );

  test(
    "首次登录强制改密 → 改密后旧密码和旧 token 均失效",
    { tag: ["@auth", "@critical", "@slow"] },
    async ({ page, request }) => {
      const adminToken = await apiLogin(request);
      const username = uniqueId("mustchange");
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "强制改密测试用户",
        password: PASSWORD,
        mustChangePassword: true,
      });

      try {
        // 改密前获取一个 access token，改密后必须失效
        const oldToken = await apiLogin(request, username, PASSWORD);

        await page.goto("/auth/login");
        await page.fill("#login-username", username);
        await page.fill("#login-password", PASSWORD);
        await page.getByRole("button", { name: "登录" }).click();

        await page.waitForURL(/\/auth\/change-password/, {
          timeout: 20_000,
        });
        await expect(
          page.getByRole("heading", { name: "修改密码" }),
        ).toBeVisible();

        await page.fill("#old-password", PASSWORD);
        await page.fill("#new-password", NEW_PASSWORD);
        await page.fill("#confirm-password", NEW_PASSWORD);
        await page.getByRole("button", { name: "确认修改" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: "密码修改成功，请重新登录" }),
        ).toBeVisible({ timeout: 20_000 });
        await page.waitForURL(/\/auth\/login/, { timeout: 20_000 });

        // 旧密码失效、新密码可登录
        const oldLogin = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: PASSWORD },
        });
        expect(oldLogin.status()).toBe(401);
        const newLogin = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: NEW_PASSWORD },
        });
        expect(newLogin.status()).toBe(200);

        // authVersion 已递增，改密前的 access token 必须 401
        const meWithOldToken = await request.get(`${E2E_API_URL}/auth/me`, {
          headers: authHeaders(oldToken),
        });
        expect(meWithOldToken.status()).toBe(401);
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );

  test(
    "管理员重置密码后目标用户登录会被强制改密",
    { tag: ["@auth", "@slow"] },
    async ({ page, request }) => {
      const adminToken = await apiLogin(request);
      const username = uniqueId("resetforce");
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "重置强制改密用户",
        password: PASSWORD,
      });

      try {
        await apiResetUserPassword(
          request,
          adminToken,
          user.userId,
          NEW_PASSWORD,
        );

        await page.goto("/auth/login");
        await page.fill("#login-username", username);
        await page.fill("#login-password", NEW_PASSWORD);
        await page.getByRole("button", { name: "登录" }).click();

        await page.waitForURL(/\/auth\/change-password/, {
          timeout: 20_000,
        });
        await expect(
          page.getByRole("heading", { name: "修改密码" }),
        ).toBeVisible();
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );
});
