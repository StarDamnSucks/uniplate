import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  clickAndWaitForApi,
  uniqueId,
  searchAndWait,
  waitForApiResponse,
  clickDropdownMenuItem,
} from "./helpers/common";

test.describe("角色管理", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/roles");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("角色管理", { timeout: 20_000 });
  });

  test("显示角色管理页面", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("角色管理");
  });

  test("角色表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "角色名称" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "权限标识" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "数据权限" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "创建时间" }),
    ).toBeVisible();
  });

  test("显示角色列表和统计", { tag: ["@smoke"] }, async ({ page }) => {
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
  });

  test("搜索角色名称", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索角色名称", "admin", "/sys-roles");
  });

  test("搜索权限标识", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索权限标识", "admin", "/sys-roles");
  });

  test("状态筛选后显示结果", { tag: ["@crud"] }, async ({ page }) => {
    await page.getByRole("combobox").filter({ hasText: "全部状态" }).click();
    await page
      .getByRole("option", { name: "正常" })
      .waitFor({ state: "visible" });
    const response = waitForApiResponse(page, "/sys-roles");
    await page.getByRole("option", { name: "正常" }).click();
    await response;
    await expect(
      page.locator('[data-slot="table-body"] [data-slot="table-row"]').first(),
    ).toContainText("正常");
  });

  test("清空筛选按钮", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索角色名称");
    await searchInput.fill("test");
    const response = waitForApiResponse(page, "/sys-roles");
    await page.getByRole("button", { name: "清空筛选" }).click();
    await response;
    await expect(searchInput).toHaveValue("");
  });

  test("刷新按钮", { tag: ["@crud"] }, async ({ page }) => {
    const refreshBtn = page.getByRole("button", { name: /刷新/ });
    await expect(refreshBtn).toBeVisible();
    await clickAndWaitForApi(page, refreshBtn, "/sys-roles");
  });

  test(
    "新建角色对话框可打开和关闭",
    { tag: ["@crud", "@slow"] },
    async ({ page }) => {
      await page.getByRole("button", { name: "新建角色" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByRole("dialog")).toContainText("新建角色");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /关闭/ })
        .click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
    },
  );

  test(
    "新建角色可分配自定义数据权限部门",
    { tag: ["@crud", "@slow"] },
    async ({ page }) => {
      const roleName = uniqueId("role_ds");
      const roleKey = `e2e_ds_${Date.now()}`;

      await page.getByRole("button", { name: "新建角色" }).click();
      await page.locator("#roleName").fill(roleName);
      await page.locator("#roleKey").fill(roleKey);
      await page.locator("#dataScope").click();
      await page.getByRole("option", { name: "自定义数据" }).click();

      await expect(page.getByText("自定义部门")).toBeVisible();
      const firstDept = page.locator('[id^="role-dept-"]').first();
      await expect(firstDept).toBeVisible({ timeout: 20_000 });
      await firstDept.click();

      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "角色创建成功" }),
      ).toBeVisible({ timeout: 20_000 });
    },
  );

  // ── CRUD 操作 ───────────────────────────────────────

  test(
    "创建 → 编辑 → 删除 角色完整流程",
    { tag: ["@crud", "@slow", "@destructive"] },
    async ({ page }) => {
      // roleName 上限 32 字符，编辑后的名称也必须控制在限制内
      const roleName = uniqueId("role");
      const roleKey = `e2e_key_${Date.now()}`;
      const editedName = `${roleName}_ed`;

      // ── 1. 创建 ──
      await test.step("创建角色", async () => {
        await page.getByRole("button", { name: "新建角色" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建角色");

        await page.locator("#roleName").fill(roleName);
        await page.locator("#roleKey").fill(roleKey);
        await page.locator("#roleSort").fill("1");
        await page.locator("#dataScope").click();
        await page.getByRole("option", { name: "全部数据" }).click();
        await page.locator("#status").click();
        await page.getByRole("option", { name: "正常" }).click();
        await page.locator("#remark").fill("E2E 测试角色");

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "角色创建成功" }),
        ).toBeVisible({ timeout: 20_000 });

        // 重新加载页面，浏览器使用已有认证重新获取数据
        await page.reload();
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("角色管理", { timeout: 20_000 });
        await expect(page.getByText(roleName, { exact: true })).toBeVisible({
          timeout: 20_000,
        });
      });

      // ── 2. 编辑 ──
      await test.step("编辑角色名称", async () => {
        await page.getByRole("button", { name: `操作 ${roleName}` }).click();
        await clickDropdownMenuItem(page, "编辑角色");
        await expect(page.getByRole("dialog")).toContainText("编辑角色");

        await page.locator("#roleName").clear();
        await page.locator("#roleName").fill(editedName);

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page.getByRole("listitem").filter({ hasText: "角色更新成功" }),
        ).toBeVisible({ timeout: 20_000 });

        // 重新加载页面
        await page.reload();
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("角色管理", { timeout: 20_000 });
        await expect(page.getByText(editedName, { exact: true })).toBeVisible({
          timeout: 20_000,
        });
        await expect(
          page.getByText(roleName, { exact: true }),
        ).not.toBeVisible();
      });

      // ── 3. 删除 ──
      await test.step("删除角色", async () => {
        await page.getByRole("button", { name: `操作 ${editedName}` }).click();
        await clickDropdownMenuItem(page, "删除角色");
        await expect(page.getByRole("alertdialog")).toContainText("删除角色");

        await page.getByRole("button", { name: "确认删除" }).click();

        await expect(
          page.getByRole("listitem").filter({ hasText: "角色删除成功" }),
        ).toBeVisible({ timeout: 20_000 });

        // 重新加载页面
        await page.reload();
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("角色管理", { timeout: 20_000 });
        await expect(
          page.getByText(editedName, { exact: true }),
        ).not.toBeVisible();
      });
    },
  );
});
