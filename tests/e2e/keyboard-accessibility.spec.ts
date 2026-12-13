import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  openMenuAction,
  submitAndExpectSuccess,
  waitForApiResponse,
} from "./helpers/common";

test.describe("键盘导航与可访问性测试", () => {
  test("登录页面 Tab 键导航顺序", { tag: ["@a11y"] }, async ({ page }) => {
    await page.goto("/auth/login");
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();

    // 初始焦点应在用户名输入框
    await expect(page.locator("#login-username")).toBeFocused();

    // Tab 到密码输入框
    await page.keyboard.press("Tab");
    await expect(page.locator("#login-password")).toBeFocused();

    // Tab 到密码可见切换按钮
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "显示密码" }),
    ).toBeFocused();

    // Tab 到登录按钮
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "登录" })).toBeFocused();
  });

  test("Dialog Escape 键关闭功能", { tag: ["@a11y"] }, async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/users");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理", { timeout: 20_000 });

    await test.step("打开新建用户对话框", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    });

    await test.step("按 Escape 关闭对话框", async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).not.toBeVisible({
        timeout: 3_000,
      });
    });
  });

  test(
    "Dialog 焦点陷阱（打开后焦点在对话框内）",
    { tag: ["@a11y"] },
    async ({ page }) => {
      await loginAs(page);
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await test.step("打开新建用户对话框", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
      });

      await test.step("验证焦点在对话框内", async () => {
        // 通过 evaluate 检查焦点元素是否在对话框内
        const isFocusInsideDialog = await page.evaluate(() => {
          const active = document.activeElement;
          if (!active) return false;
          const dialogEl = document.querySelector('[role="dialog"]');
          if (!dialogEl) return false;
          return dialogEl.contains(active);
        });
        expect(isFocusInsideDialog).toBe(true);
      });

      // 关闭对话框
      await page.keyboard.press("Escape");
    },
  );

  test(
    "确认对话框支持键盘 Enter 确认",
    { tag: ["@a11y"] },
    async ({ page }) => {
      await loginAs(page);
      await page.goto("/system/roles");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("角色管理", { timeout: 20_000 });

      await test.step("创建角色然后立即删除", async () => {
        // 创建一个临时角色用于测试
        const roleName = `a11y_role_${Date.now()}`;
        const roleKey = `a11y_key_${Date.now()}`;

        await page.getByRole("button", { name: "新建角色" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建角色");
        await page.locator("#roleName").fill(roleName);
        await page.locator("#roleKey").fill(roleKey);
        await page.locator("#roleSort").fill("99");
        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-roles",
          "角色创建成功",
        );

        // 删除该角色，测试确认对话框的键盘操作
        await page.reload();
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("角色管理", { timeout: 20_000 });

        // 按名称过滤，避免历史测试数据把新角色挤到分页之外
        const searchResponse = waitForApiResponse(page, "/sys-roles", 10_000);
        await page.getByPlaceholder("搜索角色名称").fill(roleName);
        await searchResponse;

        await openMenuAction(
          page,
          page.getByRole("button", { name: `操作 ${roleName}` }),
          "删除角色",
        );
        await expect(page.getByRole("alertdialog")).toContainText("删除角色");

        const deleteBtn = page.getByRole("button", {
          name: "确认删除",
          exact: true,
        });
        await expect(deleteBtn).toBeVisible();
        await deleteBtn.focus();
        await expect(deleteBtn).toBeFocused();

        const deleteResponse = page.waitForResponse(
          (response) =>
            response.request().method() === "DELETE" &&
            response.url().includes("/sys-roles"),
        );
        await page.keyboard.press("Enter");
        const response = await deleteResponse;
        expect(response.status()).toBe(200);
        await expect(
          page.getByRole("listitem").filter({ hasText: "角色删除成功" }),
        ).toBeVisible({ timeout: 20_000 });
      });
    },
  );

  test("图片/图标有合适的 alt 文本", { tag: ["@a11y"] }, async ({ page }) => {
    await loginAs(page);
    await page.goto("/dashboard/default");
    // goto 会触发 SPA 重载，等待认证恢复与页面渲染完成后再统计元素
    await page.locator('[data-slot="sidebar"]').waitFor({
      state: "visible",
      timeout: 20_000,
    });

    await test.step("检查页面中所有 img 标签是否有 alt 属性", async () => {
      const imagesWithoutAlt = await page.evaluate(() => {
        const images = document.querySelectorAll("img");
        return Array.from(images)
          .filter((img) => !img.hasAttribute("alt"))
          .map((img) => img.outerHTML.slice(0, 100));
      });

      expect(imagesWithoutAlt).toEqual([]);
    });
  });
});
