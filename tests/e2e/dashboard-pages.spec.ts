import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

test.describe("工作台页面", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, { timeout: 45_000, retries: 5 });
  });

  test("工作台页面加载成功", { tag: ["@smoke"] }, async ({ page }) => {
    await page.goto("/dashboard/default", { waitUntil: "domcontentloaded" });
    // 等待侧边栏渲染完成（替代 networkidle：更可靠，不依赖网络空闲判断）
    await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("heading", { level: 1 })).toContainText("你好");
    await expect(page.getByText("最近登录")).toBeVisible();
    await expect(page.getByText("最近操作")).toBeVisible();
  });
});
