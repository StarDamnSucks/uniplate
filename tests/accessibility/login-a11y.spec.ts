import { test, expect } from '../shared/fixtures/base';
import AxeBuilder from '@axe-core/playwright';

test.describe('登录页无障碍', () => {
  test('应无严重的无障碍问题', async ({ page }) => {
    await page.goto('/auth/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '登录' })).toBeVisible({ timeout: 10_000 });

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    const criticalIssues = accessibilityScanResults.violations.filter(
      (violation) => violation.impact === 'critical' || violation.impact === 'serious'
    );

    expect(criticalIssues).toEqual([]);
  });

  test('表单应有正确的标签', async ({ page }) => {
    await page.goto('/auth/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '登录' })).toBeVisible({ timeout: 10_000 });

    const usernameInput = page.locator('#login-username');
    await expect(usernameInput).toHaveAttribute('aria-label');

    const passwordInput = page.locator('#login-password');
    await expect(passwordInput).toHaveAttribute('aria-label');
  });

  test('应支持键盘导航', async ({ page }) => {
    await page.goto('/auth/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '登录' })).toBeVisible({ timeout: 10_000 });

    // 等待页面完全加载
    await page.waitForLoadState('domcontentloaded');

    // 使用 Tab 键遍历所有可聚焦元素，直到找到用户名输入框
    const maxTabs = 10;
    let usernameFocused = false;

    for (let i = 0; i < maxTabs; i++) {
      await page.keyboard.press('Tab');

      // 检查用户名输入框是否获得焦点
      usernameFocused = await page.locator('#login-username').evaluate(
        el => document.activeElement === el
      ).catch(() => false);

      if (usernameFocused) {
        break;
      }
    }

    // 验证用户名输入框获得焦点
    expect(usernameFocused).toBe(true);

    // Tab 到密码输入框
    await page.keyboard.press('Tab');
    await expect(page.locator('#login-password')).toBeFocused();

    // 密码可见切换按钮
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('button', { name: '显示密码' }),
    ).toBeFocused();

    // Tab 到登录按钮
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '登录' })).toBeFocused();
  });
});
