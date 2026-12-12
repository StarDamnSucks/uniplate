import { test, expect } from "./fixtures/base";
import { loginAs, loginViaApi } from "./helpers/auth";

test.describe("菜单管理", () => {
  let menuStatusMutated = false;
  /** 停用根目录前先记住 ID；停用后 tree 不再返回该节点 */
  let rootMenuIdForRestore = "";

  /** 通过菜单树解析根目录 ID，避免写死 seed 主键 */
  async function getRootMenuId(
    page: import("@playwright/test").Page,
    token: string,
  ): Promise<string> {
    const response = await page.request.get("/api/sys-menus/tree", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status()).toBe(200);
    const tree = (await response.json()).data as Array<{
      menuId: string;
      menuName: string;
    }>;
    const root = tree.find((item) => item.menuName === "系统管理");
    expect(root, "未找到种子根菜单 系统管理").toBeTruthy();
    return root!.menuId;
  }

  test.afterEach(async ({ page }) => {
    if (!menuStatusMutated) return;
    menuStatusMutated = false;
    try {
      const token = await loginViaApi(page);
      const rootMenuId =
        rootMenuIdForRestore || (await getRootMenuId(page, token));
      rootMenuIdForRestore = "";
      const csrfToken = (await page.context().cookies()).find(
        (cookie) => cookie.name === "csrf_token",
      )?.value;
      await page.request.patch(`/api/sys-menus/${rootMenuId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-CSRF-Token": csrfToken ?? "",
        },
        data: { status: 1 },
      });
    } catch {
      // 清理失败时保留原始测试错误
    }
  });

  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/menus");
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "菜单管理" }),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("显示菜单管理页面", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "菜单管理" }),
    ).toBeVisible();
  });

  test("菜单表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    // 验证表头包含关键列
    await expect(
      table.getByRole("columnheader", { name: "菜单名称" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "类型" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "路径" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "权限标识" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "排序" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
  });

  test("新建菜单按钮可点击", { tag: ["@crud"] }, async ({ page }) => {
    const addBtn = page.getByRole("button", { name: /新建菜单/ });
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    // 应弹出新建菜单对话框
    await expect(page.getByRole("dialog")).toBeVisible();
    // 关闭对话框（避免干扰后续测试）
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /关闭/ })
      .click();
  });

  test("搜索菜单名称", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索菜单名称");
    await searchInput.fill("系统管理");
    await expect(searchInput).toHaveValue("系统管理");
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    await expect(rows.first()).toContainText("系统管理");
    await expect(rows.first()).toBeVisible();
  });

  test("清空筛选按钮", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索菜单名称");
    await expect(searchInput).toBeVisible();
    await searchInput.fill("test");
    await page.getByRole("button", { name: /清空/ }).click();
    await expect(searchInput).toHaveValue("");
    await expect(
      page.locator('[data-slot="table-body"] [data-slot="table-row"]').first(),
    ).toBeVisible();
  });

  test("展开树形菜单列表", { tag: ["@crud"] }, async ({ page }) => {
    // 查找树形表格中的展开按钮（ChevronRight 图标按钮）
    const table = page.locator('[data-slot="table"]');
    const firstRow = table
      .locator('[data-slot="table-body"] [data-slot="table-row"]')
      .first();
    // 展开/折叠按钮带 aria-label（展开菜单 / 折叠菜单）
    const expandBtn = firstRow.getByRole("button", { name: /展开|折叠/ });

    await expect(expandBtn).toBeVisible();
    const initialCount = await table.locator('[data-slot="table-row"]').count();
    // 使用 force:true 绕过 flex 容器层叠覆盖导致 pointer events 被拦截的问题
    await expandBtn.click({ force: true });
    await expect
      .poll(() => table.locator('[data-slot="table-row"]').count(), {
        timeout: 5_000,
      })
      .toBeGreaterThan(initialCount);
  });

  test("刷新按钮触发列表重新加载", { tag: ["@crud"] }, async ({ page }) => {
    const responsePromise = page.waitForResponse(
      (resp) =>
        resp.url().includes("/sys-menus") &&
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

  test("菜单状态切换", { tag: ["@crud"] }, async ({ page }) => {
    const tokenBefore = await loginViaApi(page);
    rootMenuIdForRestore = await getRootMenuId(page, tokenBefore);

    const table = page.locator('[data-slot="table"]');
    const firstRow = table
      .locator('[data-slot="table-body"] [data-slot="table-row"]')
      .first();
    const editBtn = firstRow.getByRole("button", { name: /编辑/ });

    await expect(editBtn).toBeVisible();
    await editBtn.click();
    await expect(page.getByRole("dialog")).toContainText(/编辑/);

    // 切换状态
    const statusSelect = page.locator("#status");
    await expect(statusSelect).toBeVisible();
    await statusSelect.click();
    await page.getByRole("option", { name: "停用" }).click();

    menuStatusMutated = true;
    await page.getByRole("button", { name: "保存" }).click();
    await expect(
      page.getByRole("listitem").filter({ hasText: /保存成功|更新成功/ }),
    ).toBeVisible({ timeout: 20_000 });

    // 停用后菜单会从树中消失，无法再通过 UI 恢复；直接调 API 还原根目录，
    // 避免影响依赖启用菜单的后续导航测试。
    const token = await loginViaApi(page);
    const csrfToken = (await page.context().cookies()).find(
      (cookie) => cookie.name === "csrf_token",
    )?.value;
    await page.request.patch(`/api/sys-menus/${rootMenuIdForRestore}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-CSRF-Token": csrfToken ?? "",
      },
      data: { status: 1 },
    });
    menuStatusMutated = false;
    rootMenuIdForRestore = "";
  });
});
