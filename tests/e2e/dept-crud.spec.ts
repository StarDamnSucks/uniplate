import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

test.describe("部门管理", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/depts");
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("显示部门管理页面", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
    ).toBeVisible();
  });

  test("部门表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    // 验证表头包含关键列
    await expect(
      table.getByRole("columnheader", { name: "部门名称" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "排序" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "负责人" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "联系电话" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "邮箱" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
  });

  test("新建部门按钮可点击", { tag: ["@crud"] }, async ({ page }) => {
    const addBtn = page.getByRole("button", { name: /新建部门/ });
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    // 应弹出新建部门对话框
    await expect(page.getByRole("dialog")).toBeVisible();
    // 关闭对话框（避免干扰后续测试）
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /关闭/ })
      .click();
  });

  // 注意：部门管理页面是树形结构，没有搜索功能
  // 搜索相关的测试已移除

  test("展开/折叠树形部门列表", { tag: ["@crud"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    const rows = table.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    // 其他用例可能创建新的顶级部门，不能假设第一行就是种子根部门
    const rootRow = rows.filter({ hasText: "Uniplate科技" }).first();
    await expect(rootRow).toBeVisible({ timeout: 20_000 });
    await expect(table.getByText("深圳总公司")).toHaveCount(0);

    const expandBtn = rootRow.getByRole("button", { name: "展开部门" });
    await expect(expandBtn).toBeVisible();
    // 使用 force:true 绕过 flex 容器层叠覆盖导致 pointer events 被拦截的问题
    await expandBtn.click({ force: true });

    await expect(table.getByText("深圳总公司")).toBeVisible({
      timeout: 10_000,
    });

    const collapseBtn = rootRow.getByRole("button", { name: "折叠部门" });
    await collapseBtn.click({ force: true });
    await expect(table.getByText("深圳总公司")).toHaveCount(0);
  });

  test("刷新按钮触发列表重新加载", { tag: ["@crud"] }, async ({ page }) => {
    const responsePromise = page.waitForResponse(
      (resp) =>
        resp.url().includes("/sys-depts") &&
        resp.request().method() === "GET" &&
        resp.status() === 200,
      { timeout: 20_000 },
    );
    await page.getByRole("button", { name: /刷新/ }).click();
    await responsePromise;
    await expect(
      page.locator('[data-slot="table-body"] [data-slot="table-row"]').first(),
    ).toBeVisible();
  });
});
