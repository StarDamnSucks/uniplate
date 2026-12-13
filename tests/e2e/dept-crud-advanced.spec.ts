import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import { submitAndExpectSuccess } from "./helpers/common";

test.describe("部门管理 - 高级操作", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/depts");
    await expect(
      page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("新增子部门", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("找到一个父部门行并点击新增子部门按钮", async () => {
      const rows = page.locator(
        '[data-slot="table-body"] [data-slot="table-row"]',
      );
      await expect(rows.first()).toBeVisible({ timeout: 20_000 });

      const firstRow = rows.first();
      const addSubBtn = firstRow.getByRole("button", { name: /^新增子/ });
      await expect(addSubBtn).toBeVisible();
      await addSubBtn.click();
    });

    await test.step("填写子部门信息", async () => {
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("新建部门");
      await dialog.locator("#deptName").fill(`子部门_e2e_${Date.now()}`);

      await submitAndExpectSuccess(
        page,
        "保存",
        "/api/sys-depts",
        /保存成功|创建成功/,
      );
    });
  });

  test("打开部门编辑对话框", { tag: ["@crud"] }, async ({ page }) => {
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });

    const expandBtn = page.getByRole("button", { name: /^展开部门/ }).first();
    await expect(expandBtn).toBeVisible();
    await expandBtn.click();
    await expect(rows.nth(1)).toBeVisible();

    await test.step("打开第二级部门的编辑对话框", async () => {
      const secondRow = rows.nth(1);
      const editBtn = secondRow.getByRole("button", { name: /^编辑/ });
      await editBtn.click();
    });

    await test.step("验证编辑对话框已打开", async () => {
      await expect(page.getByRole("dialog")).toContainText(/编辑/);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    });
  });

  test(
    "新建部门表单必填校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建部门对话框", async () => {
        await page.getByRole("button", { name: /新建部门/ }).click();
        await expect(page.getByRole("dialog")).toContainText("新建部门");
      });

      await test.step("不填必填字段直接保存", async () => {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "保存" })
          .click();
        await expect(
          page.getByRole("alert").filter({ hasText: "请输入部门名称" }),
        ).toBeVisible();
      });

      // 关闭对话框并确认关闭
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /关闭/ }).click();
      await expect(dialog).not.toBeVisible();
    },
  );

  test("部门状态切换", { tag: ["@crud"] }, async ({ page }) => {
    const deptName = `E2E状态部门_${Date.now()}`;

    await test.step("先创建一个部门", async () => {
      await page.getByRole("button", { name: /新建部门/ }).click();
      await expect(page.getByRole("dialog")).toContainText("新建部门");

      await page.locator("#deptName").fill(deptName);
      await page.locator("#orderNum").fill("99");
      await page.locator("#leader").fill("状态测试");

      await submitAndExpectSuccess(
        page,
        "保存",
        "/api/sys-depts",
        /保存成功|创建成功/,
      );
    });

    await test.step("编辑部门切换状态为停用", async () => {
      await page.reload();
      await expect(
        page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
      ).toBeVisible({ timeout: 20_000 });

      await expect(page.getByText(deptName, { exact: true })).toBeVisible({
        timeout: 20_000,
      });

      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: deptName });
      const editBtn = row.getByRole("button", { name: /编辑/i });
      await editBtn.click();

      await expect(page.getByRole("dialog")).toContainText(/编辑/);

      // 切换状态为停用
      await page.locator("#status").click();
      await page.getByRole("option", { name: "停用" }).click();

      await submitAndExpectSuccess(
        page,
        "保存",
        "/api/sys-depts",
        /保存成功|更新成功/,
        "PATCH",
      );
    });

    // 清理：删除测试部门
    await test.step("清理：删除测试部门", async () => {
      await page.reload();
      await expect(
        page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
      ).toBeVisible({ timeout: 20_000 });

      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: deptName });
      const deleteBtn = row.getByRole("button", { name: /删除/i });
      await expect(deleteBtn).toBeVisible();
      await deleteBtn.click();
      await expect(page.getByRole("alertdialog")).toContainText("删除");
      await page.getByRole("button", { name: "确认删除" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: /删除成功/ }),
      ).toBeVisible({ timeout: 20_000 });
    });
  });

  test(
    "创建 → 编辑 → 删除 部门完整流程",
    { tag: ["@crud", "@slow", "@destructive"] },
    async ({ page }) => {
      const deptName = `E2E部门_${Date.now()}`;
      const editedName = `${deptName}_已编辑`;

      await test.step("创建部门", async () => {
        await page.getByRole("button", { name: /新建部门/ }).click();
        await expect(page.getByRole("dialog")).toContainText("新建部门");

        await page.locator("#deptName").fill(deptName);
        await page.locator("#orderNum").fill("99");
        await page.locator("#leader").fill("E2E 测试负责人");
        await page.locator("#phone").fill("13800138000");
        await page.locator("#email").fill("dept_e2e@test.com");
        await page.locator("#status").click();
        await page.getByRole("option", { name: "正常" }).click();

        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-depts",
          /保存成功|创建成功/,
        );
      });

      await test.step("编辑部门名称", async () => {
        await page.reload();
        await expect(
          page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
        ).toBeVisible({ timeout: 20_000 });

        await expect(page.getByText(deptName, { exact: true })).toBeVisible({
          timeout: 20_000,
        });

        // 找到对应部门行，点击编辑按钮
        const row = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: deptName });
        const editBtn = row.getByRole("button", { name: /编辑/i });
        await editBtn.click();

        await expect(page.getByRole("dialog")).toContainText(/编辑/);

        await page.locator("#deptName").clear();
        await page.locator("#deptName").fill(editedName);

        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-depts",
          /保存成功|更新成功/,
          "PATCH",
        );

        // 验证编辑后的名称出现在列表中
        await page.reload();
        await expect(page.getByText(editedName, { exact: true })).toBeVisible({
          timeout: 20_000,
        });
      });

      await test.step("删除部门", async () => {
        const row = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: editedName });
        const deleteBtn = row.getByRole("button", { name: /删除/i });
        await deleteBtn.click();

        await expect(page.getByRole("alertdialog")).toContainText("删除");

        await page.getByRole("button", { name: "确认删除" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: /删除成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 验证部门已从列表中消失
        await page.reload();
        await expect(
          page.getByText(editedName, { exact: true }),
        ).not.toBeVisible();
      });
    },
  );
});
