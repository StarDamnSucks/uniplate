import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

/** 应用名称 - 从侧边栏获取，如需修改品牌名只需改此处 */
const APP_NAME = "Uniplate";

test.describe("侧边栏导航", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
  });

  test("侧边栏显示应用名称", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/dashboard/default");
    // 应用名称显示在侧边栏头部
    const sidebarHeader = page.locator('[data-slot="sidebar-header"]');
    await expect(sidebarHeader).toContainText(APP_NAME);
  });

  test("根路径重定向到工作台", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/dashboard");
    await page.waitForURL("/dashboard/default");
    await expect(page).toHaveURL(/\/dashboard\/default/);
  });

  test(
    "点击侧边栏导航到用户管理",
    { tag: ["@smoke", "@critical"] },
    async ({ page }) => {
      await page.goto("/dashboard/default");
      // 通过侧边栏中的链接文字点击跳转
      await page.getByRole("link", { name: "用户管理" }).first().click();
      await page.waitForURL("/system/users");
      await expect(page).toHaveURL(/\/system\/users/);
    },
  );

  test(
    "点击侧边栏导航到角色管理",
    { tag: ["@smoke", "@critical"] },
    async ({ page }) => {
      await page.goto("/dashboard/default");
      await page.getByRole("link", { name: "角色管理" }).first().click();
      await page.waitForURL("/system/roles");
      await expect(page).toHaveURL(/\/system\/roles/);
    },
  );

  test("点击侧边栏导航到菜单管理", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/dashboard/default");
    await page.getByRole("link", { name: "菜单管理" }).first().click();
    await page.waitForURL("/system/menus");
    await expect(page).toHaveURL(/\/system\/menus/);
  });

  test("点击侧边栏导航到部门管理", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/dashboard/default");
    await page.getByRole("link", { name: "部门管理" }).first().click();
    await page.waitForURL("/system/depts");
    await expect(page).toHaveURL(/\/system\/depts/);
  });

  test(
    "侧边栏显示后端返回的导航分组",
    { tag: ["@smoke"] },
    async ({ page }) => {
      await page.goto("/dashboard/default");
      // 验证侧边栏中存在分组标签
      const sidebarContent = page.locator('[data-slot="sidebar-content"]');
      await expect(sidebarContent).toContainText("系统管理");
    },
  );

  test("侧边栏折叠和展开", { tag: ["@navigation"] }, async ({ page }) => {
    await page.goto("/dashboard/default");
    await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();

    const sidebar = page.locator('[data-slot="sidebar"][data-state]');
    const sidebarTrigger = page.getByRole("button", {
      name: "Toggle Sidebar",
    });

    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await sidebarTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await sidebarTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
  });

  test("Cmd+K 搜索对话框", { tag: ["@navigation"] }, async ({ page }) => {
    await page.goto("/dashboard/default");

    await test.step("按 Cmd+K 打开搜索", async () => {
      await expect(page.getByRole("button", { name: /^搜索/ })).toBeVisible();
      await page.keyboard.press("Meta+k");
      await expect(page.getByPlaceholder(/搜索页面/)).toBeVisible({
        timeout: 5_000,
      });
    });

    await test.step("搜索用户管理并跳转", async () => {
      const searchInput = page.getByPlaceholder(/搜索页面/);
      await searchInput.fill("用户");
      const option = page.getByRole("option", { name: "用户管理" });
      await expect(option).toBeVisible({ timeout: 3_000 });
      await option.click();
      await expect(page).toHaveURL(/\/system\/users/);
    });
  });

  test("浏览器标题随路由变化", { tag: ["@navigation"] }, async ({ page }) => {
    await page.goto("/system/users");
    await expect(page).toHaveTitle("用户管理 · Uniplate");
    await page.goto("/system/roles");
    await expect(page).toHaveTitle("角色管理 · Uniplate");
  });

  test("面包屑应展示层级", { tag: ["@navigation"] }, async ({ page }) => {
    await page.goto("/system/logs/login");
    const breadcrumb = page.getByRole("navigation", { name: "breadcrumb" });
    await expect(breadcrumb).toContainText("首页");
    await expect(breadcrumb).toContainText("日志管理");
    await expect(breadcrumb).toContainText("登录日志");
    await expect(
      breadcrumb.getByText("登录日志", { exact: true }),
    ).toHaveAttribute("aria-current", "page");
  });
});
