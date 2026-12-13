import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  clickAndWaitForApi,
  searchAndWait,
  waitForApiResponse,
} from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

test.describe("登录日志", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/logs/login");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("登录日志", { timeout: 20_000 });
  });

  test("显示登录日志页面", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("登录日志");
  });

  test("登录日志表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "用户名" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "IP 地址" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "登录地点" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "浏览器" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "系统" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "消息" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "登录时间" }),
    ).toBeVisible();
  });

  test("搜索用户名", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索用户名", "admin", "/sys-logs/logins");
  });

  test("搜索 IP 地址", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索 IP 地址", "127.0.0.1", "/sys-logs/logins");
  });

  test("状态筛选", { tag: ["@crud"] }, async ({ page }) => {
    await page.getByRole("combobox").filter({ hasText: "状态" }).click();
    await page
      .getByRole("option", { name: "成功" })
      .waitFor({ state: "visible" });
    const response = waitForApiResponse(page, "/sys-logs/logins");
    await page.getByRole("option", { name: "成功" }).click();
    await response;
    await expect(
      page.locator('[data-slot="table-body"] [data-slot="table-row"]').first(),
    ).toContainText("成功");
  });

  test("清空筛选按钮", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索用户名");
    await searchInput.fill("test");
    const response = waitForApiResponse(page, "/sys-logs/logins");
    await page.getByRole("button", { name: "清空筛选" }).click();
    await response;
    await expect(searchInput).toHaveValue("");
  });

  test("刷新按钮", { tag: ["@crud"] }, async ({ page }) => {
    const refreshBtn = page.getByRole("button", { name: /刷新/ });
    await expect(refreshBtn).toBeVisible();
    await clickAndWaitForApi(page, refreshBtn, "/sys-logs/logins");
  });

  test(
    "登录日志列表分页 - 真实翻页与每页条数",
    { tag: ["@crud"] },
    async ({ page, request }) => {
      const prefix = `e2e_login_page_${Date.now()}`;

      // 制造 12 条失败登录日志，确保至少 2 页
      for (let i = 0; i < 12; i += 1) {
        const response = await request.post(`${E2E_API_URL}/auth/login`, {
          data: {
            username: `${prefix}_${String(i).padStart(2, "0")}`,
            password: "WrongPass123",
          },
        });
        expect(response.status()).toBe(401);
      }

      await searchAndWait(page, "搜索用户名", prefix, "/sys-logs/logins");

      const paginationInfo = page.getByText(/第 \d+ \/ \d+ 页，共 \d+ 条/);
      await expect(paginationInfo).toBeVisible({ timeout: 20_000 });
      const total = Number(
        (await paginationInfo.innerText()).match(/共 (\d+) 条/)?.[1] ?? "0",
      );
      expect(total).toBeGreaterThanOrEqual(12);
      const totalPages = Math.ceil(total / 10);
      expect(totalPages).toBeGreaterThanOrEqual(2);

      const rows = page.locator(
        '[data-slot="table-body"] [data-slot="table-row"]',
      );
      await expect(rows).toHaveCount(Math.min(10, total));
      const firstPageFirstRow = await rows.first().innerText();

      const nextBtn = page.getByRole("button", { name: "下一页" });
      await expect(nextBtn).toHaveAttribute("aria-disabled", "false");
      await clickAndWaitForApi(page, nextBtn, "/sys-logs/logins");
      await expect(
        page.getByText(new RegExp(`第 2 / ${totalPages} 页，共 ${total} 条`)),
      ).toBeVisible({ timeout: 10_000 });
      await expect(rows).toHaveCount(Math.min(10, total - 10));
      expect(await rows.first().innerText()).not.toBe(firstPageFirstRow);

      const sizeSelect = page.getByRole("combobox", { name: "每页条数" });
      await sizeSelect.click();
      const sizeResponse = waitForApiResponse(page, "/sys-logs/logins");
      await page.getByRole("option", { name: "20" }).click();
      await sizeResponse;
      await expect(rows).toHaveCount(Math.min(20, total));
    },
  );

  test("删除单条登录日志确认对话框", { tag: ["@crud"] }, async ({ page }) => {
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    const rowCount = await rows.count();
    expect(rowCount).toBeGreaterThan(0);

    const firstRow = rows.first();
    const deleteBtn = firstRow.getByRole("button", { name: /删除/ });
    await expect(deleteBtn).toBeVisible();
    await deleteBtn.click();
    await expect(page.getByRole("alertdialog")).toContainText("删除登录日志");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /取消/i })
      .click();
    await expect(page.getByRole("alertdialog")).not.toBeVisible();
  });

  test("批量清理登录日志", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("点击批量清理按钮", async () => {
      const cleanupBtn = page.getByRole("button", { name: /批量清理/i });
      await expect(cleanupBtn).toBeVisible();
      await cleanupBtn.click();
    });

    // 含日期输入的表单使用 Dialog（项目约定），不是 AlertDialog
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("批量清理登录日志");
    await expect(page.locator("#login-cleanup-date")).toBeVisible();

    await dialog.getByRole("button", { name: /取消/i }).click();
    await expect(dialog).not.toBeVisible();
  });
});
