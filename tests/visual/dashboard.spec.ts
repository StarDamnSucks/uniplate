import { test, expect } from '../shared/fixtures/base';

import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from '../shared/e2e-env';

test.describe('仪表盘可视化', () => {
  test.beforeEach(async ({ page }) => {
    // 登录
    await page.goto('/auth/login');
    await page.fill('#login-username', E2E_ADMIN_USERNAME);
    await page.fill('#login-password', E2E_ADMIN_PASSWORD);
    await page.getByRole('button', { name: '登录' }).click();
    await page.waitForURL(/\/dashboard/);
  });

  test('仪表盘页面截图对比', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    // 登录 toast 为瞬时元素，等待其消失后再截图
    await expect(page.getByText('登录成功')).toBeHidden({ timeout: 6_000 });

    await expect(page).toHaveScreenshot('dashboard.png', {
      maxDiffPixelRatio: 0.01,
      // 最近登录/操作来自真实接口，时间戳每次不同；仅遮蔽内容，保留版式校验
      mask: [page.getByTestId('activity-meta')],
    });
  });
});
