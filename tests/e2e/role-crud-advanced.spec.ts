import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import { apiCreateRole, apiDeleteRole, apiLogin } from "./helpers/api";
import {
  clickAndWaitForApi,
  searchAndWait,
  waitForApiResponse,
  clickDropdownMenuItem,
} from "./helpers/common";

test.describe("角色管理 - 高级操作", () => {
  /** 跟踪本 describe 中创建的角色名，用于 afterEach 自动清理 */
  const createdRoleNames: string[] = [];
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/roles");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("角色管理", { timeout: 20_000 });
  });

  /** 自动清理本测试中创建的角色（即使测试失败也会执行） */
  test.afterEach(async ({ page }) => {
    const roleName = createdRoleNames.pop();
    if (!roleName) return;

    try {
      await page.goto("/system/roles");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("角色管理", { timeout: 20_000 });

      await page.getByPlaceholder("搜索角色名称").fill(roleName);
      await waitForApiResponse(page, "/sys-roles");
      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: roleName });
      if (
        await row
          .count()
          .then((c) => c > 0)
          .catch(() => false)
      ) {
        // 打开下拉菜单，然后点击“删除角色”菜单项
        // 注意：删除操作在 DropdownMenu 中渲染为 role="menuitem"，不是 button
        await row.getByRole("button", { name: `操作 ${roleName}` }).click();
        await clickDropdownMenuItem(page, "删除角色");
        await page.getByRole("button", { name: "确认删除" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "角色删除成功" }),
        )
          .toBeVisible({ timeout: 20_000 })
          .catch(() => {});
      }
    } catch {
      // afterEach 清理失败时不抛异常
    }
  });

  test(
    "新建角色表单校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建角色对话框", async () => {
        await page.getByRole("button", { name: "新建角色" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建角色");
      });

      await test.step("不填必要字段直接保存", async () => {
        // 角色名称和权限标识为空时保存按钮应禁用
        const saveBtn = page
          .getByRole("dialog")
          .getByRole("button", { name: "保存" });
        await expect(saveBtn).toBeDisabled();
      });

      await test.step("只填角色名称，权限标识为空", async () => {
        await page.locator("#roleName").fill("仅名称测试");
        const saveBtn = page
          .getByRole("dialog")
          .getByRole("button", { name: "保存" });
        await expect(saveBtn).toBeDisabled();
      });

      await test.step("只填权限标识，角色名称为空", async () => {
        await page.locator("#roleName").clear();
        await page.locator("#roleKey").fill("test_only_key");
        const saveBtn = page
          .getByRole("dialog")
          .getByRole("button", { name: "保存" });
        await expect(saveBtn).toBeDisabled();
      });

      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /关闭/ })
        .click();
    },
  );

  test("分配数据权限弹窗交互", { tag: ["@crud"] }, async ({ page }) => {
    const roleName = `datascope_role_${Date.now()}`;
    const roleKey = `datascope_key_${Date.now()}`;

    await test.step("打开新建角色对话框", async () => {
      await page.getByRole("button", { name: "新建角色" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建角色");
    });

    await test.step("填写角色基本信息", async () => {
      await page.locator("#roleName").fill(roleName);
      await page.locator("#roleKey").fill(roleKey);
      await page.locator("#roleSort").fill("50");
    });

    await test.step("切换数据权限为「自定义数据」", async () => {
      await page.locator("#dataScope").click();
      await page.getByRole("option", { name: "自定义数据" }).click();
    });

    await test.step("切换数据权限为「本部门及以下」", async () => {
      await page.locator("#dataScope").click();
      await page.getByRole("option", { name: "本部门及以下" }).click();
    });

    await test.step("切换数据权限为「仅本人数据」", async () => {
      await page.locator("#dataScope").click();
      await page.getByRole("option", { name: /仅本人数据/ }).click();
    });

    await test.step("保存角色并验证创建成功", async () => {
      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: /角色创建成功|创建成功/ }),
      ).toBeVisible({ timeout: 20_000 });
    });

    createdRoleNames.push(roleName);
  });

  test("角色状态切换", { tag: ["@crud"] }, async ({ page }) => {
    const roleName = `status_role_${Date.now()}`;
    const roleKey = `status_key_${Date.now()}`;

    await test.step("创建新角色", async () => {
      await page.getByRole("button", { name: "新建角色" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建角色");

      await page.locator("#roleName").fill(roleName);
      await page.locator("#roleKey").fill(roleKey);
      await page.locator("#roleSort").fill("99");

      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: /角色创建成功|创建成功/ }),
      ).toBeVisible({ timeout: 20_000 });
    });

    createdRoleNames.push(roleName);

    await test.step("编辑角色切换状态为停用", async () => {
      await page.reload();
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("角色管理", { timeout: 20_000 });

      await page.getByPlaceholder("搜索角色名称").fill(roleName);
      await waitForApiResponse(page, "/sys-roles");

      await page.getByRole("button", { name: `操作 ${roleName}` }).click();
      await clickDropdownMenuItem(page, "编辑角色");
      await expect(page.getByRole("dialog")).toContainText("编辑角色");

      // 切换状态为停用
      await page.locator("#status").click();
      await page.getByRole("option", { name: "停用" }).click();

      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "角色更新成功" }),
      ).toBeVisible({ timeout: 20_000 });
    });
  });

  test(
    "编辑角色权限树（勾选/取消菜单）",
    { tag: ["@crud", "@slow"] },
    async ({ page }) => {
      const roleName = `menu_tree_role_${Date.now()}`;
      const roleKey = `menu_tree_key_${Date.now()}`;

      await test.step("先创建一个角色", async () => {
        await page.getByRole("button", { name: "新建角色" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建角色");

        await page.locator("#roleName").fill(roleName);
        await page.locator("#roleKey").fill(roleKey);
        await page.locator("#roleSort").fill("50");

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: /角色创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });

      createdRoleNames.push(roleName);

      await test.step("打开分配菜单弹窗", async () => {
        await page.reload();
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("角色管理", { timeout: 20_000 });

        await page.getByPlaceholder("搜索角色名称").fill(roleName);
        await waitForApiResponse(page, "/sys-roles");

        await page.getByRole("button", { name: `操作 ${roleName}` }).click();
        await clickDropdownMenuItem(page, "分配菜单");
      });

      await test.step("等待菜单树加载", async () => {
        await expect(page.getByRole("dialog")).toContainText("分配菜单权限");
        await expect(page.getByRole("dialog")).toContainText("菜单");
      });

      await test.step("勾选第一个可见菜单复选框", async () => {
        // 找到对话框中第一个可见的复选框并点击
        const checkboxes = page.getByRole("dialog").getByRole("checkbox");
        const cbCount = await checkboxes.count();

        if (cbCount > 0) {
          // 勾选第一个
          await checkboxes.first().check();
          // 验证已选中
          await expect(checkboxes.first()).toBeChecked();

          // 取消勾选
          await checkboxes.first().uncheck();
          await expect(checkboxes.first()).not.toBeChecked();

          // 再次勾选用于保存
          await checkboxes.first().check();
        }
      });

      await test.step("保存菜单权限", async () => {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "保存权限" })
          .click();
        await expect(
          page.getByRole("listitem").filter({ hasText: /成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });
    },
  );

  test(
    "角色列表分页 - 真实翻页与每页条数",
    { tag: ["@crud"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const prefix = `E2E分页角色_${suffix}`;
      const createdIds: string[] = [];

      try {
        // 角色默认每页 10 条，预置 13 条确保两页
        for (let i = 0; i < 13; i += 1) {
          const role = await apiCreateRole(request, token, {
            roleName: `${prefix}_${String(i).padStart(2, "0")}`,
            roleKey: `e2e_page_${suffix}_${i}`,
            roleSort: 90,
            dataScope: 5,
          });
          createdIds.push(role.roleId);
        }

        await searchAndWait(page, "搜索角色名称", prefix, "/sys-roles");

        const paginationInfo = page.getByText(/第 \d+ \/ \d+ 页，共 \d+ 条/);
        await expect(paginationInfo).toBeVisible({ timeout: 20_000 });
        const total = Number(
          (await paginationInfo.innerText()).match(/共 (\d+) 条/)?.[1] ?? "0",
        );
        expect(total).toBeGreaterThanOrEqual(13);
        const totalPages = Math.ceil(total / 10);
        expect(totalPages).toBeGreaterThanOrEqual(2);

        const rows = page.locator(
          '[data-slot="table-body"] [data-slot="table-row"]',
        );
        await expect(rows).toHaveCount(Math.min(10, total));
        const firstPageFirstRow = await rows.first().innerText();

        const nextBtn = page.getByRole("button", { name: "下一页" });
        await expect(nextBtn).toHaveAttribute("aria-disabled", "false");
        await clickAndWaitForApi(page, nextBtn, "/sys-roles");
        await expect(
          page.getByText(new RegExp(`第 2 / ${totalPages} 页，共 ${total} 条`)),
        ).toBeVisible({ timeout: 10_000 });
        await expect(rows).toHaveCount(Math.min(10, total - 10));
        expect(await rows.first().innerText()).not.toBe(firstPageFirstRow);

        const sizeSelect = page.getByRole("combobox", { name: "每页条数" });
        await sizeSelect.click();
        const sizeResponse = waitForApiResponse(page, "/sys-roles");
        await page.getByRole("option", { name: "20" }).click();
        await sizeResponse;
        await expect(rows).toHaveCount(Math.min(20, total));
      } finally {
        for (const id of createdIds) {
          await apiDeleteRole(request, token, id);
        }
      }
    },
  );
});
