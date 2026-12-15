import { test, expect } from "./fixtures/base";
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from "../shared/e2e-env";
import { loginAs } from "./helpers/auth";
import { clickDropdownMenuItem } from "./helpers/common";

test.describe("认证流程", () => {
  test("登录页面加载正常", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.locator("#login-username")).toBeVisible();
    await expect(page.locator("#login-password")).toBeVisible();
    await expect(page.getByRole("button", { name: "登录" })).toBeVisible();
  });

  test("登录页可访问隐私政策", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/auth/login");
    await page.getByRole("link", { name: "《隐私政策》" }).click();
    await expect(page).toHaveURL(/\/privacy/);
    await expect(
      page.getByRole("heading", { name: "隐私政策" }),
    ).toBeVisible();
  });

  test(
    "登录成功跳转到仪表盘",
    { tag: ["@smoke", "@critical"] },
    async ({ page }) => {
      await test.step("打开登录页", async () => {
        await page.goto("/auth/login");
      });
      await test.step("填写登录表单并提交", async () => {
        await page.fill("#login-username", E2E_ADMIN_USERNAME);
        await page.fill("#login-password", E2E_ADMIN_PASSWORD);
        await page.getByRole("button", { name: "登录" }).click();
      });
      await test.step("验证跳转到仪表盘", async () => {
        await page.waitForURL(/\/dashboard/);
        await expect(page).toHaveURL(/\/dashboard/);
      });
    },
  );

  test("错误密码显示错误提示", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/auth/login");

    await page.fill("#login-username", E2E_ADMIN_USERNAME);
    await page.fill("#login-password", "wrongpassword");
    await page.getByRole("button", { name: "登录" }).click();

    // Sonner toast 出现错误提示
    await expect(page.locator("[data-sonner-toast]")).toBeVisible();
  });

  test("空表单显示校验错误", { tag: ["@validation"] }, async ({ page }) => {
    await page.goto("/auth/login");
    // 直接点击提交，不填写表单
    await page.getByRole("button", { name: "登录" }).click();

    // 用户名和密码字段应有 aria-invalid 标记
    await expect(page.locator("#login-username")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.locator("#login-password")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  test("登出返回登录页", { tag: ["@smoke", "@critical"] }, async ({ page }) => {
    await test.step("先登录", async () => {
      await loginAs(page);
    });
    await test.step("打开用户菜单并退出登录", async () => {
      // 打开用户菜单（侧边栏底部的用户头像/名称区域）
      await page
        .locator('[data-slot="sidebar-footer"]')
        .getByRole("button")
        .click();
      await clickDropdownMenuItem(page, "退出登录");
    });
    await test.step("验证返回登录页", async () => {
      await page.waitForURL("/auth/login");
      await expect(page).toHaveURL(/\/auth\/login/);
    });
  });

  test("回车键提交登录", { tag: ["@auth"] }, async ({ page }) => {
    await page.goto("/auth/login");
    await page.fill("#login-username", E2E_ADMIN_USERNAME);
    await page.fill("#login-password", E2E_ADMIN_PASSWORD);
    // 在密码输入框按 Enter
    await page.locator("#login-password").press("Enter");
    await page.waitForURL(/\/dashboard/);
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
