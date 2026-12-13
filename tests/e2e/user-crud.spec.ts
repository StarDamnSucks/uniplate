import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import { apiCreateUser, apiDeleteUser, apiLogin } from "./helpers/api";
import {
  uniqueId,
  searchAndWait,
  waitForApiResponse,
  openRowActions,
  clickAndWaitForApi,
} from "./helpers/common";

/** 分页用例创建的用户，测试结束后清理 */
const createdUserIds: string[] = [];

test.describe("用户管理", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/users");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理", { timeout: 20_000 });
  });

  test.afterEach(async ({ request }) => {
    const userIds = createdUserIds.splice(0);
    if (userIds.length === 0) return;
    const token = await apiLogin(request);
    for (const userId of userIds) {
      await apiDeleteUser(request, token, userId);
    }
  });

  test("显示用户管理页面标题", { tag: ["@smoke"] }, async ({ page }) => {
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理");
  });

  test("用户表格显示正确列", { tag: ["@smoke"] }, async ({ page }) => {
    const table = page.locator('[data-slot="table"]');
    await expect(table).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "用户", exact: true }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "邮箱" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "手机号" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "部门" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "角色" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: "创建时间" }),
    ).toBeVisible();
  });

  test("搜索用户名称", { tag: ["@crud"] }, async ({ page }) => {
    await searchAndWait(page, "搜索用户名/昵称...", "admin", "/sys-users");
    await expect(
      page.getByRole("table").getByText("admin", { exact: true }),
    ).toBeVisible();

    // 反向断言：不存在的用户不应出现在结果中
    await searchAndWait(
      page,
      "搜索用户名/昵称...",
      `no_such_user_${Date.now()}`,
      "/sys-users",
    );
    await expect(page.getByText("未找到匹配用户，试试清空筛选")).toBeVisible();
  });

  test("状态筛选", { tag: ["@crud"] }, async ({ page }) => {
    await page.getByRole("combobox").filter({ hasText: /全部/ }).click();
    await page
      .getByRole("option", { name: "正常" })
      .waitFor({ state: "visible" });
    const response = waitForApiResponse(page, "/sys-users");
    await page.getByRole("option", { name: "正常" }).click();
    await response;

    // 正向 + 反向：结果集必须全部为“正常”，且不能为空
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]',
    );
    await expect(async () => {
      const count = await rows.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        await expect(rows.nth(i)).toContainText("正常");
      }
    }).toPass({ timeout: 20_000 });

    // 切到停用后，结果中不能出现“正常”
    await page.getByRole("combobox").filter({ hasText: /正常/ }).click();
    const disabledResponse = waitForApiResponse(page, "/sys-users");
    await page.getByRole("option", { name: "停用" }).click();
    await disabledResponse;
    await expect(async () => {
      const count = await rows.count();
      for (let i = 0; i < count; i += 1) {
        await expect(rows.nth(i)).not.toContainText("正常");
      }
    }).toPass({ timeout: 20_000 });
  });

  test("刷新按钮触发列表重新加载", { tag: ["@crud"] }, async ({ page }) => {
    const responsePromise = page.waitForResponse(
      (resp) =>
        resp.url().includes("/sys-users") &&
        resp.request().method() === "GET" &&
        resp.status() === 200,
      { timeout: 20_000 },
    );
    await page.getByRole("button", { name: /刷新/ }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    await expect(
      page.locator('[data-slot="table-body"] [data-slot="table-row"]').first(),
    ).toBeVisible();
  });

  test("新建用户按钮可点击", { tag: ["@crud"] }, async ({ page }) => {
    const addBtn = page.getByRole("button", { name: /新建用户/ });
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("清空筛选按钮", { tag: ["@crud"] }, async ({ page }) => {
    const searchInput = page.getByPlaceholder("搜索用户名/昵称...");
    await searchInput.fill("test");
    await page.getByRole("button", { name: "清空筛选" }).click();
    await expect(searchInput).toHaveValue("");
  });

  test(
    "分页内容验证 - 真实翻页与每页条数",
    { tag: ["@crud", "@smoke"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const prefix = uniqueId("page_user");
      const total = 12;

      // API 预置 12 条数据，确保固定为 2 页，不再依赖 if (!isDisabled) 空转
      for (let i = 0; i < total; i += 1) {
        const user = await apiCreateUser(request, token, {
          username: `${prefix}_${String(i).padStart(2, "0")}`,
          nickname: `分页测试用户${i}`,
          password: "Str0ngPass123",
        });
        createdUserIds.push(user.userId);
      }

      await searchAndWait(page, "搜索用户名/昵称...", prefix, "/sys-users");
      const rows = page.locator(
        '[data-slot="table-body"] [data-slot="table-row"]',
      );
      await expect(page.getByText(/第 1 \/ 2 页，共 12 条/)).toBeVisible({
        timeout: 20_000,
      });
      await expect(rows).toHaveCount(10);
      const firstPageFirstRow = await rows.first().innerText();

      // 下一页：页码、行数、首行内容都必须变化
      const pagination = page.getByRole("navigation", { name: "分页" });
      await clickAndWaitForApi(
        page,
        pagination.getByRole("button", { name: "下一页" }),
        "/sys-users",
      );
      await expect(page.getByText(/第 2 \/ 2 页，共 12 条/)).toBeVisible();
      await expect(rows).toHaveCount(2);
      expect(await rows.first().innerText()).not.toBe(firstPageFirstRow);

      // 回到首页并切换每页 20 条：12 条应合并为 1 页
      await clickAndWaitForApi(
        page,
        pagination.getByRole("button", { name: "首页" }),
        "/sys-users",
      );
      await expect(page.getByText(/第 1 \/ 2 页，共 12 条/)).toBeVisible();

      await page.getByRole("combobox", { name: "每页条数" }).click();
      const sizeResponse = waitForApiResponse(page, "/sys-users");
      await page.getByRole("option", { name: "20" }).click();
      await sizeResponse;

      await expect(page.getByText(/第 1 \/ 1 页，共 12 条/)).toBeVisible();
      await expect(rows).toHaveCount(12);
    },
  );

  test("首页/末页快捷跳转按钮可见", { tag: ["@smoke"] }, async ({ page }) => {
    const pagination = page.getByRole("navigation", { name: "分页" });
    await expect(
      pagination.getByRole("button", { name: /首页/ }),
    ).toBeVisible();
    await expect(
      pagination.getByRole("button", { name: /末页/ }),
    ).toBeVisible();
  });

  // ── CRUD 操作 ───────────────────────────────────────

  test(
    "创建 → 编辑 → 删除 用户完整流程",
    { tag: ["@crud", "@slow", "@destructive"] },
    async ({ page }) => {
      const username = uniqueId("e2e_user");
      const nickname = `E2E 测试用户_${Date.now()}`;
      const editedUsername = `${username}_edited`;

      const userRow = (name: string) =>
        page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: name });

      // ── 1. 创建 ──
      await test.step("创建用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");
        await page.locator("#create-email").fill("e2e@test.com");
        await page.locator("#create-phone").fill("13800138000");
        await page.locator("#create-status").click();
        await page.getByRole("option", { name: "正常" }).click();

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /创建成功|用户创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 通过搜索框按用户名精确查找刚创建的用户，并等待搜索请求完成
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;
        await expect(userRow(username)).toBeVisible({ timeout: 20_000 });
      });

      // ── 2. 编辑 ──
      await test.step("编辑用户名", async () => {
        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");

        await page.locator("#create-username").clear();
        await page.locator("#create-username").fill(editedUsername);

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /更新成功|用户更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 搜索框按用户名精确定位编辑后的用户，并等待搜索请求完成
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(editedUsername);
        await searchResponse;
        await expect(userRow(editedUsername)).toBeVisible({ timeout: 20_000 });
      });

      // ── 3. 删除 ──
      await test.step("删除用户", async () => {
        await openRowActions(page, editedUsername, "删除用户");
        await expect(page.getByRole("alertdialog")).toContainText("删除用户");

        await page.getByRole("button", { name: "确认删除" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /删除成功|用户删除成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 删除成功后列表会按当前搜索条件刷新，直接确认该行消失
        await expect(userRow(editedUsername)).not.toBeVisible({
          timeout: 20_000,
        });
      });
    },
  );
});
