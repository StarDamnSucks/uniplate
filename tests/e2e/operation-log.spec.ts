import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  clickAndWaitForApi,
  searchAndWait,
  waitForApiResponse,
} from "./helpers/common";

test.describe("操作日志", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/logs/operation");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("操作日志", { timeout: 20_000 });
  });

  test("显示操作日志页面", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("操作日志");
  });

  test("操作日志表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "标题" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "操作人" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "业务类型" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "操作时间" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "耗时" }),
    ).toBeVisible();
  });

  test("搜索标题", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索标题", "登录", "/sys-logs/operations");
  });

  test("搜索操作人", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索操作人", "admin", "/sys-logs/operations");
  });

  test("业务类型筛选", { tag: ["@crud"] }, async ({ page }) => {
    await page.getByRole("combobox").filter({ hasText: "全部业务" }).click();
    await page
      .getByRole("option", { name: "新增" })
      .waitFor({ state: "visible" });
    const response = waitForApiResponse(page, "/sys-logs/operations");
    await page.getByRole("option", { name: "新增" }).click();
    await response;
  });

  test("状态筛选", { tag: ["@crud"] }, async ({ page }) => {
    await page.getByRole("combobox").filter({ hasText: "全部状态" }).click();
    await page
      .getByRole("option", { name: "成功" })
      .waitFor({ state: "visible" });
    const response = waitForApiResponse(page, "/sys-logs/operations");
    await page.getByRole("option", { name: "成功" }).click();
    await response;
  });

  test("清空筛选按钮", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索标题");
    await searchInput.fill("test");
    const response = waitForApiResponse(page, "/sys-logs/operations");
    await page.getByRole("button", { name: "清空筛选" }).click();
    await response;
    await expect(searchInput).toHaveValue("");
  });

  test("刷新按钮", { tag: ["@crud"] }, async ({ page }) => {
    const refreshBtn = page.getByRole("button", { name: /刷新/ });
    await expect(refreshBtn).toBeVisible();
    await clickAndWaitForApi(page, refreshBtn, "/sys-logs/operations");
  });
});
