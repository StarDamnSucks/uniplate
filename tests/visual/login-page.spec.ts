import { test, expect } from '../shared/fixtures/base';

test.describe('登录页可视化', () => {
  test('登录页截图对比', async ({ page }) => {
    await page.goto('/auth/login');
    await page.waitForLoadState('networkidle');

    // 截图对比
    await expect(page).toHaveScreenshot('login-page.png', {
      maxDiffPixelRatio: 0.01, // 允许 1% 的像素差异
    });
  });

  test('登录页深色模式截图对比', async ({ page }) => {
    await page.goto('/auth/login');
    await page.locator('#login-username').waitFor({ state: 'visible' });
    await page.waitForLoadState('networkidle');

    // 切换到深色模式
    await page.evaluate(() => {
      document.documentElement.classList.add('dark');
    });

    await expect(page).toHaveScreenshot('login-page-dark.png', {
      maxDiffPixelRatio: 0.01,
    });
  });
});
