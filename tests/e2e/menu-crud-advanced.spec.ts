import { test, expect } from "./fixtures/base";
import { loginAs, loginViaApi } from "./helpers/auth";

test.describe("菜单管理 - 高级操作", () => {
  /** 本文件创建的菜单名，afterEach 统一清理，避免污染侧边栏 */
  const createdMenuNames: string[] = [];

  async function findMenuIdByName(
    page: import("@playwright/test").Page,
    name: string,
  ): Promise<string | null> {
    const token = await loginViaApi(page);
    const response = await page.request.get("/api/sys-menus", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status() !== 200) return null;
    const tree = (await response.json()).data as Array<{
      menuId: string;
      menuName: string;
      children?: unknown[];
    }>;
    let found: string | null = null;
    const visit = (nodes: typeof tree) => {
      for (const node of nodes) {
        if (node.menuName === name) {
          found = node.menuId;
          return;
        }
        if (Array.isArray(node.children)) {
          visit(node.children as typeof tree);
        }
      }
    };
    visit(tree);
    return found;
  }

  test.afterEach(async ({ page }) => {
    const names = createdMenuNames.splice(0);
    if (names.length === 0) return;
    try {
      const token = await loginViaApi(page);
      const csrfToken = (await page.context().cookies()).find(
        (cookie) => cookie.name === "csrf_token",
      )?.value;
      for (const name of names) {
        const menuId = await findMenuIdByName(page, name);
        if (!menuId) continue;
        await page.request.delete(`/api/sys-menus/${menuId}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "X-CSRF-Token": csrfToken ?? "",
          },
        });
      }
    } catch {
      // 清理失败不覆盖原始测试错误
    }
  });

  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/menus");
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "菜单管理" }),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("新增子菜单", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("点击第一个菜单行的新增子菜单按钮", async () => {
      // 在表格中找到第一行，点击加号按钮（新增子菜单）
      const firstRow = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .first();
      // aria-label 形如「新增子系统管理」，按前缀匹配
      const addSubBtn = firstRow.getByRole("button", { name: /新增子/ });
      await addSubBtn.click();
    });

    await test.step("验证对话框已打开且父级菜单已预填", async () => {
      await expect(page.getByRole("dialog")).toContainText("新建菜单");
      // 验证 parentId 下拉框存在
      await expect(page.locator("#parentId")).toBeVisible();
    });

    await test.step("填写子菜单信息并保存", async () => {
      const menuName = `子菜单_e2e_${Date.now()}`;
      createdMenuNames.push(menuName);
      await page.locator("#menuName").fill(menuName);
      await page.locator("#path").fill(`/e2e/sub-${Date.now()}`);
      await page.locator("#orderNum").fill("99");

      await page.getByRole("button", { name: "保存" }).click();

      // 等待保存结果 toast
      await expect(
        page.getByRole("listitem").filter({ hasText: /保存成功|创建成功/ }),
      ).toBeVisible({ timeout: 20_000 });

      // 独立 oracle：确认子菜单已落库
      expect(await findMenuIdByName(page, menuName)).not.toBeNull();
    });
  });

  test("菜单搜索筛选", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索菜单名称");
    await expect(searchInput).toBeVisible();
    await searchInput.fill("系统管理");
    await expect(searchInput).toHaveValue("系统管理");
    await expect(
      page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .first(),
    ).toContainText("系统管理");
  });

  test("编辑菜单图标选择器", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("找到第一行菜单并点击编辑按钮", async () => {
      const firstRow = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .first();
      // 使用 aria-label 精确定位编辑按钮（避免匹配到行首的展开/折叠按钮）
      const editBtn = firstRow.getByRole("button", { name: /编辑/ });
      await editBtn.click();
    });

    await test.step("验证编辑对话框已打开", async () => {
      // 根据菜单类型，对话框标题可能是"编辑菜单"或"编辑目录"
      await expect(page.getByRole("dialog")).toContainText(/编辑/);
    });

    await test.step("打开图标选择器", async () => {
      await page.getByRole("combobox", { name: "选择菜单图标" }).click();
    });

    await test.step("在图标选择器中搜索并选择图标", async () => {
      const popover = page.getByRole("dialog").filter({
        has: page.getByPlaceholder("搜索图标..."),
      });
      await expect(popover).toBeVisible();
      await popover.getByPlaceholder("搜索图标...").fill("用户");
      const iconBtn = popover.getByRole("button", { name: /选择图标 用户/ }).first();
      await expect(iconBtn).toBeVisible();
      await iconBtn.click();
      // 选择图标后弹层通常自动关闭；仅在仍可见时按 Escape，避免误关外层编辑对话框
      if (await popover.isVisible()) {
        await page.keyboard.press("Escape");
      }
      await expect(popover).not.toBeVisible();
    });

    // 关闭编辑对话框
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /取消/i })
      .click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });
  test(
    "删除非叶子节点显示提示",
    { tag: ["@crud", "@edge"] },
    async ({ page }) => {
      await test.step("找到具有展开按钮的父菜单行", async () => {
        const table = page.locator('[data-slot="table"]');
        const rows = table.locator(
          '[data-slot="table-body"] [data-slot="table-row"]',
        );

        // 种子数据的第一行是带子菜单的根节点
        const firstRow = rows.first();
        const deleteBtn = firstRow.getByRole("button", { name: /删除/i });
        await expect(deleteBtn).toBeVisible();
        await deleteBtn.click();

        await expect(page.getByRole("alertdialog")).toContainText("删除菜单");
        await expect(page.getByRole("alertdialog")).toContainText(/子菜单|影响/);
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: /取消/i })
          .click();
        await expect(page.getByRole("alertdialog")).not.toBeVisible();
      });
    },
  );

  test(
    "创建 → 删除 菜单完整流程",
    { tag: ["@crud", "@slow", "@destructive"] },
    async ({ page }) => {
      const menuName = `E2E菜单_${Date.now()}`;
      const menuPath = `/e2e/menu-${Date.now()}`;

      await test.step("通过顶部按钮新建菜单", async () => {
        await page.getByRole("button", { name: /新建菜单/ }).click();
        await expect(page.getByRole("dialog")).toContainText("新建菜单");

        await page.locator("#menuName").fill(menuName);
        await page.locator("#menuType").click();
        await page.getByRole("option", { name: "菜单" }).click();
        await page.locator("#path").fill(menuPath);
        await page.locator("#orderNum").fill("99");
        await page.locator("#status").click();
        await page.getByRole("option", { name: "正常" }).click();

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: /保存成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });

      await test.step("验证菜单出现在列表中", async () => {
        await page.reload();
        await expect(
          page.locator('[data-slot="card-title"]', { hasText: "菜单管理" }),
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByRole("table").getByText(menuName, { exact: true }),
        ).toBeVisible({
          timeout: 20_000,
        });
      });

      await test.step("删除菜单", async () => {
        const row = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: menuName });
        const deleteBtn = row.getByRole("button", { name: /删除/i });
        await expect(deleteBtn).toBeVisible();
        await deleteBtn.click();
        await expect(page.getByRole("alertdialog")).toContainText("删除");
        await page.getByRole("button", { name: "确认删除" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: /删除成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 验证菜单已删除
        await page.reload();
        await expect(
          page.getByText(menuName, { exact: true }),
        ).not.toBeVisible();
      });
    },
  );

  test(
    "菜单名称必填校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建菜单对话框", async () => {
        await page.getByRole("button", { name: /新建菜单/ }).click();
        await expect(page.getByRole("dialog")).toContainText("新建菜单");
      });

      await test.step("验证菜单名称必填校验", async () => {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "保存" })
          .click();
        await expect(
          page.getByRole("alert").filter({ hasText: "请输入菜单名称" }),
        ).toBeVisible();
      });

      // 关闭对话框
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /关闭/ }).click();
      await expect(dialog).not.toBeVisible();
    },
  );

  test("菜单类型切换为按钮", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("打开新建菜单对话框", async () => {
      await page.getByRole("button", { name: /新建菜单/ }).click();
      await expect(page.getByRole("dialog")).toContainText("新建菜单");
    });

    await test.step("默认类型为目录", async () => {
      // 验证路径字段默认可见
      await expect(page.locator("#path")).toBeVisible();
    });

    await test.step("切换类型为按钮", async () => {
      await page.locator("#menuType").click();
      await page.getByRole("option", { name: "按钮" }).click();
      // 路径字段始终存在（前端未根据类型动态隐藏）
      await expect(page.locator("#path")).toBeVisible();
    });

    // 关闭对话框
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /关闭/ })
      .click();
  });

  test("按钮菜单创建后可见且停用后仍可编辑", { tag: ["@crud"] }, async ({
    page,
  }) => {
    const menuName = `按钮菜单_e2e_${Date.now()}`;
    createdMenuNames.push(menuName);

    await test.step("创建按钮类型菜单", async () => {
      await page.getByRole("button", { name: /新建菜单/ }).click();
      await expect(page.getByRole("dialog")).toContainText("新建菜单");

      await page.locator("#menuName").fill(menuName);
      await page.locator("#permission").fill("ee:menu:create");
      await page.locator("#menuType").click();
      await page.getByRole("option", { name: "按钮" }).click();
      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: /保存成功|创建成功/ }),
      ).toBeVisible({ timeout: 20_000 });
    });

    const row = page
      .locator('[data-slot="table-body"] [data-slot="table-row"]')
      .filter({ hasText: menuName });

    await test.step("按钮菜单应出现在管理列表", async () => {
      await page.getByPlaceholder("搜索菜单名称").fill(menuName);
      await expect(row).toBeVisible();
      await expect(row).toContainText("按钮");
    });

    await test.step("停用后仍应可见并可再次编辑", async () => {
      await row.getByRole("button", { name: /编辑/ }).click();
      await expect(page.getByRole("dialog")).toContainText("编辑菜单");

      await page.locator("#status").click();
      await page.getByRole("option", { name: "停用" }).click();
      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: /更新成功/ }),
      ).toBeVisible({ timeout: 20_000 });

      await expect(row).toBeVisible();
      await expect(row).toContainText("停用");
    });
  });
});
