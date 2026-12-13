import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

test.describe("响应式布局测试", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
  });

  test(
    "桌面端视口（1280px）侧边栏完整显示",
    { tag: ["@responsive"] },
    async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/dashboard/default");

      // 侧边栏应完整可见
      await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
      const sidebarText = await page
        .locator('[data-slot="sidebar"]')
        .textContent();
      expect(sidebarText).toBeTruthy();
    },
  );

  test(
    "平板视口（768px）侧边栏可折叠/隐藏",
    { tag: ["@responsive"] },
    async ({ page }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.goto("/dashboard/default");

      // 侧边栏应存在
      await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
      // 主内容区域必须在平板视口可见
      await expect(page.locator("main")).toBeVisible();
    },
  );

  test(
    "移动端视口（375px）核心功能可访问",
    { tag: ["@responsive"] },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto("/dashboard/default");

      // 页面不应崩溃
      await expect(page.locator('[id="root"]')).toBeVisible({
        timeout: 20_000,
      });

      // 验证没有被重定向到登录页
      expect(page.url()).not.toContain("/auth/login");

      // 移动端下侧边栏可能被隐藏或变为抽屉式，页面主体必须可见且不横向溢出
      await expect(page.locator("main")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    },
  );

  test("移动端登录页面表单适配", { tag: ["@responsive"] }, async ({ page }) => {
    // beforeEach 已登录；已登录用户访问 /auth/login 会被重定向到首页，
    // 这里先清除会话（cookie），再验证未登录状态下的登录页布局。
    await page.context().clearCookies();
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/auth/login");

    // 登录表单应完整可见
    await expect(page.locator("#login-username")).toBeVisible();
    await expect(page.locator("#login-password")).toBeVisible();
    await expect(page.getByRole("button", { name: "登录" })).toBeVisible();
  });
});
