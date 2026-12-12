import { test, expect } from '../shared/fixtures/base';
import AxeBuilder from '@axe-core/playwright';

import { loginAs } from '../shared/helpers/auth';

test.describe('导航无障碍', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('你好');
  });

  test('仪表盘页面应无严重的无障碍问题', async ({ page }) => {
    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    const criticalIssues = accessibilityScanResults.violations.filter(
      (violation) => violation.impact === 'critical' || violation.impact === 'serious'
    );

    expect(criticalIssues).toEqual([]);
  });

  test('侧边栏导航应支持键盘操作', async ({ page }) => {
    // 侧边栏中的"系统管理"是分组标题，不是可操作链接
    // 使用"用户管理"作为测试目标，它是实际的可操作链接
    const menuItem = page
      .locator('[data-slot="sidebar"]')
      .getByRole('link', { name: '用户管理' });
    await menuItem.focus();
    await page.keyboard.press('Enter');

    // 等待导航到用户管理页面
    await page.waitForURL(/\/system\/users/, { timeout: 10_000 });

    // 等待页面加载完成
    await page.waitForLoadState('domcontentloaded');

    // 验证页面标题（使用 data-slot="card-title" 而不是 heading）
    await expect(
      page
        .getByRole('main')
        .locator('[data-slot="card-title"]')
        .filter({ hasText: '用户管理' })
        .first(),
    ).toContainText('用户管理', { timeout: 10_000 });
  });
});
