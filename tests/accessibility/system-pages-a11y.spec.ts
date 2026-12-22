import { test, expect } from "../shared/fixtures/base";
import AxeBuilder from "@axe-core/playwright";

import { loginAs } from "../shared/helpers/auth";

const PAGED_PAGES = [
  { path: "/system/users", title: "用户管理" },
  { path: "/system/roles", title: "角色管理" },
  { path: "/system/logs/login", title: "登录日志" },
  { path: "/system/logs/operation", title: "操作日志" },
] as const;

const TREE_PAGES = [
  { path: "/system/menus", title: "菜单管理" },
  { path: "/system/depts", title: "部门管理" },
] as const;

test.describe("系统页面无障碍", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
  });

  for (const item of PAGED_PAGES) {
    test(`${item.title}应无严重无障碍问题`, async ({ page }) => {
      await page.goto(item.path);
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText(item.title, { timeout: 15_000 });
      await expect(page.locator('[data-slot="table-body"]')).not.toContainText(
        "正在加载",
      );
      await expect(page.getByText(/第 \d+ \/ \d+ 页/)).toBeVisible();
      // 加载中的按钮带 disabled:opacity-50，axe 会把半透明文字判成对比度不足；
      // WCAG 对 inactive 控件豁免，等加载态结束再扫描，避免把瞬时状态当回归。
      await expect(
        page.getByRole("button", { name: "刷新" }).first(),
      ).toBeEnabled();

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      const seriousOrCritical = results.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      );
      expect(seriousOrCritical).toEqual([]);
    });
  }

  for (const item of TREE_PAGES) {
    test(`${item.title}应无严重无障碍问题`, async ({ page }) => {
      await page.goto(item.path);
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText(item.title, { timeout: 15_000 });
      await expect(page.locator('[data-slot="table-body"]')).not.toContainText(
        "正在加载",
      );

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      const seriousOrCritical = results.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      );
      expect(seriousOrCritical).toEqual([]);
    });
  }

  test("新建用户弹窗应无严重无障碍问题", async ({ page }) => {
    await page.goto("/system/users");
    await page.getByRole("button", { name: "新建用户" }).click();
    await expect(page.getByRole("dialog", { name: "新建用户" })).toBeVisible();
    // 角色选项异步加载完成前，触发器是 disabled + opacity-50，同样会触发
    // 对比度告警；等它可交互后再做 axe 扫描。
    await expect(page.locator("#user-roles")).toBeEnabled();
    // disabled 解除后 opacity-50 仍会经历 transition-all，等过渡结束，
    // 避免 axe 在中间帧读到半透明文字，误报对比度不足。
    await expect(page.locator("#user-roles")).toHaveCSS("opacity", "1");

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    const seriousOrCritical = results.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(seriousOrCritical).toEqual([]);
  });
});
