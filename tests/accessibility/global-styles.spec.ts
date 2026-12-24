/**
 * @file 全局样式仅作用于显式声明边框、轮廓颜色的元素
 *
 * 防止重新引入 `* { border-color; outline-color }` 兜底，同时确认组件级
 * 主题边框与键盘焦点指示在移除全局兜底后仍然可见。
 */
import type { Page } from "@playwright/test";

import { expect, test } from "../shared/fixtures/base";
import { loginAs } from "../shared/helpers/auth";

/**
 * 把主题变量解析成浏览器计算后的颜色值
 *
 * 避免测试依赖 CSS 自定义属性与 `getComputedStyle()` 的字符串序列化格式。
 */
async function resolveVariableColor(
  page: Page,
  variable: string,
): Promise<string> {
  return page.evaluate((variable) => {
    const probe = document.createElement("div");
    probe.style.color = `var(${variable})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, variable);
}

test.describe("全局边框与焦点样式", () => {
  test("未显式声明的普通元素不应继承主题边框或轮廓色", async ({ page }) => {
    await page.goto("/auth/login");
    await expect(page.locator("main").first()).toBeVisible();

    const expectedRing = await resolveVariableColor(page, "--ring");
    const styles = await page
      .locator("main")
      .first()
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          color: style.color,
          borderTopColor: style.borderTopColor,
          outlineColor: style.outlineColor,
        };
      });

    expect(styles.borderTopColor).toBe(styles.color);
    expect(styles.outlineColor).not.toBe(expectedRing);
  });

  test("显式主题边框与键盘焦点指示仍然可见", async ({ page }) => {
    await page.goto("/auth/login");
    const username = page.locator("#login-username");
    await expect(username).toBeVisible();
    await page.locator("#login-password").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(username).toBeFocused();

    const expectedInput = await resolveVariableColor(page, "--input");
    const inputStyle = await username.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        boxShadow: style.boxShadow,
        borderTopColor: style.borderTopColor,
      };
    });
    expect(inputStyle.boxShadow).not.toBe("none");
    expect(inputStyle.borderTopColor).toBe(expectedInput);

    await loginAs(page);
    const quickLink = page.locator('main a[href="/system/users"]').first();
    await expect(quickLink).toBeVisible();
    await quickLink.focus();
    await expect(quickLink).toBeFocused();

    const expectedBorder = await resolveVariableColor(page, "--border");
    const quickLinkStyle = await quickLink.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        boxShadow: style.boxShadow,
        borderTopColor: style.borderTopColor,
      };
    });
    expect(quickLinkStyle.boxShadow).not.toBe("none");
    expect(quickLinkStyle.borderTopColor).toBe(expectedBorder);

    await page.goto("/system/users");
    await expect(page.locator('[data-slot="table-body"]')).not.toContainText(
      "正在加载",
    );
    const firstRow = page.locator('[data-slot="table-body"] tr').first();
    await expect(firstRow).toBeVisible();
    const rowBorder = await firstRow.evaluate(
      (element) => getComputedStyle(element).borderBottomColor,
    );
    expect(rowBorder).toBe(expectedBorder);
  });

  test("未自定义焦点样式的链接仍保留浏览器轮廓", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { name: "隐私政策" })).toBeVisible();
    await page.keyboard.press("Tab");
    const backLink = page.getByRole("link", { name: /返回登录/ });
    await expect(backLink).toBeFocused();

    const focusStyle = await backLink.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(focusStyle.outlineStyle).not.toBe("none");
    expect(focusStyle.outlineWidth).toBeGreaterThan(0);
  });
});
