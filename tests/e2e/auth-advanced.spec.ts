import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import { apiCreateUser, apiDeleteUser, apiLogin } from "./helpers/api";
import { uniqueId } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

test.describe("认证流程 - 高级场景", () => {
  test(
    "刷新页面后保持登录状态",
    { tag: ["@auth", "@critical"] },
    async ({ page }) => {
      await test.step("先登录系统", async () => {
        await loginAs(page);
      });

      await test.step("刷新页面", async () => {
        await page.reload({ waitUntil: "load" });
        // 等待 SPA 重新初始化 + restoreSession 完成
        await page
          .locator('[data-slot="sidebar"]')
          .waitFor({ state: "visible", timeout: 20_000 });
      });

      await test.step("验证仍停留在仪表盘，未跳转到登录页", async () => {
        await expect(page).toHaveURL(/\/dashboard/);
        await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
      });
    },
  );

  test(
    "Token 过期后自动跳转登录页",
    { tag: ["@auth", "@edge"] },
    async ({ page }) => {
      await test.step("先登录系统", async () => {
        await loginAs(page);
      });

      await test.step("拦截 token 刷新接口使其失败", async () => {
        // 拦截 auth/refresh 请求使其返回 401，模拟 refresh token 过期
        await page.route("**/auth/refresh", async (route) => {
          await route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({
              code: 401,
              message: "token 已过期",
              data: null,
            }),
          });
        });
      });

      await test.step("访问需要认证的页面触发 API 请求", async () => {
        // 导航到用户管理页，页面会尝试用现有 access token 请求 API
        // API 会返回 401 → 拦截器尝试 refresh → refresh 被我们拦截返回 401 → 跳转登录页
        await page.goto("/system/users", { waitUntil: "load" });
      });

      await test.step("验证被重定向到登录页", async () => {
        // 等待异步重定向到登录页
        await page.waitForURL(/\/auth\/login/, { timeout: 20_000 });
        await expect(page).toHaveURL(/\/auth\/login/);
      });

      // 清理路由拦截
      await page.unroute("**/auth/refresh");
    },
  );

  test(
    "业务请求 401 后自动刷新并重试成功",
    { tag: ["@auth", "@critical"] },
    async ({ page }) => {
      await loginAs(page);
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });
      await expect(
        page.getByRole("table").getByText("admin", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });

      let usersListCalls = 0;
      let usersRequests = 0;
      let refreshCalls = 0;
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/auth/refresh") refreshCalls += 1;
        if (url.pathname === "/api/sys-users") usersRequests += 1;
      });

      await page.route("**/api/sys-users**", async (route) => {
        const url = new URL(route.request().url());
        if (
          route.request().method() !== "GET" ||
          url.pathname !== "/api/sys-users"
        ) {
          await route.continue();
          return;
        }
        usersListCalls += 1;
        if (usersListCalls === 1) {
          // 让首个请求带无效 Token 真正打到后端，返回真实 401
          await route.continue({
            headers: {
              ...route.request().headers(),
              authorization: "Bearer expired-token",
            },
          });
          return;
        }
        await route.continue();
      });

      try {
        // 刷新按钮触发一次列表请求，被拦截为 401 后应自动刷新并重试
        await page.getByRole("button", { name: /刷新/ }).click();

        await expect
          .poll(() => usersRequests, { timeout: 20_000 })
          .toBeGreaterThanOrEqual(2);
        expect(refreshCalls).toBe(1);
        await expect(
          page.getByRole("table").getByText("admin", { exact: true }),
        ).toBeVisible({ timeout: 20_000 });
      } finally {
        await page.unroute("**/api/sys-users**");
      }
    },
  );

  test(
    "连续 10 次错误登录后锁定账号",
    { tag: ["@auth", "@slow", "@edge"] },
    async ({ page, request }) => {
      test.setTimeout(180_000);
      const username = uniqueId("lockout");
      const correctPassword = "Str0ngPass123";

      const adminToken = await apiLogin(request);
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "锁定测试用户",
        password: correctPassword,
      });

      try {
        await page.goto("/auth/login");
        await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();

        await test.step("连续 10 次输入错误密码", async () => {
          const loginBtn = page.getByRole("button", { name: "登录" });
          for (let i = 0; i < 10; i++) {
            await page.fill("#login-username", username);
            await page.fill("#login-password", `wrong_password_${i}`);
            await loginBtn.click();
            await expect(loginBtn).toBeEnabled({ timeout: 15_000 });
          }
        });

        await test.step("第 11 次即使密码正确也必须被锁定拒绝", async () => {
          await page.fill("#login-username", username);
          await page.fill("#login-password", correctPassword);
          await page.getByRole("button", { name: "登录" }).click();

          await expect(
            page
              .getByRole("listitem")
              .filter({ hasText: "登录失败次数过多，请稍后重试" })
              .first(),
          ).toBeVisible({ timeout: 20_000 });
          await expect(page).not.toHaveURL(/\/dashboard/);
        });

        await test.step("API 直接登录同样返回锁定错误", async () => {
          const response = await request.post(`${E2E_API_URL}/auth/login`, {
            data: { username, password: correctPassword },
          });
          expect(response.status()).toBe(401);
          const body = await response.json();
          expect(body.message).toContain("登录失败次数过多");
        });
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );
});
