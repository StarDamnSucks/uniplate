import { type Page } from "@playwright/test";

import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

/** 读取当前主题状态 */
async function themeState(page: Page) {
  return page.evaluate(() => ({
    isDark: document.documentElement.classList.contains("dark"),
    mode: document.documentElement.getAttribute("data-theme-mode"),
  }));
}

/** 通过真实主题按钮切换一次 */
async function cycleTheme(page: Page) {
  await page.getByRole("button", { name: /当前主题/ }).click();
}

test.describe("暗色模式测试", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/dashboard/default");
    await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({
      timeout: 20_000,
    });
  });

  test(
    "通过主题开关循环切换：浅色 → 深色 → 跟随系统",
    { tag: ["@theme"] },
    async ({ page }) => {
      const toggle = page.getByRole("button", { name: /当前主题/ });
      await expect(toggle).toHaveAttribute("aria-label", /浅色/);
      expect(await themeState(page)).toEqual({ isDark: false, mode: "light" });

      await cycleTheme(page);
      await expect(toggle).toHaveAttribute("aria-label", /深色/);
      expect(await themeState(page)).toEqual({ isDark: true, mode: "dark" });

      const cookies = await page.context().cookies();
      expect(
        cookies.find((cookie) => cookie.name === "theme_mode")?.value,
      ).toBe("dark");

      await cycleTheme(page);
      await expect(toggle).toHaveAttribute("aria-label", /跟随系统/);
      expect((await themeState(page)).mode).toBe("system");

      await cycleTheme(page);
      await expect(toggle).toHaveAttribute("aria-label", /浅色/);
      expect(await themeState(page)).toEqual({ isDark: false, mode: "light" });
    },
  );

  test("深色模式刷新后仍保持", { tag: ["@theme"] }, async ({ page }) => {
    await cycleTheme(page);
    await expect.poll(async () => (await themeState(page)).mode).toBe("dark");

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: /当前主题/ })).toHaveAttribute(
      "aria-label",
      /深色/,
    );
    expect(await themeState(page)).toEqual({ isDark: true, mode: "dark" });
  });

  test("深色模式下表单显示与交互正常", { tag: ["@theme"] }, async ({ page }) => {
    await cycleTheme(page);
    await expect.poll(async () => (await themeState(page)).isDark).toBe(true);

    await page.goto("/system/users");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理", { timeout: 20_000 });

    await page.getByRole("button", { name: "新建用户" }).click();
    await expect(page.getByRole("dialog")).toContainText("新建用户");
    await expect(page.locator("#create-username")).toBeVisible();

    await page.locator("#create-username").fill("dark_mode_test_user");
    await page.locator("#create-nickname").fill("暗色模式测试");
    await expect(page.locator("#create-username")).toHaveValue(
      "dark_mode_test_user",
    );

    await page
      .getByRole("dialog")
      .getByRole("button", { name: /关闭/ })
      .click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });
});
