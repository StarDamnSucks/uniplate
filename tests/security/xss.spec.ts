import { test, expect } from '../shared/fixtures/base';

import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from '../shared/e2e-env';
import { loginAs } from '../shared/helpers/auth';
import { API_BASE_URL } from './api-url';

test.describe('XSS 防护', () => {
  test('输入框内容不应被当作 HTML 执行', async ({ page }) => {
    let dialogTriggered = false;
    page.on('dialog', async (dialog) => {
      dialogTriggered = true;
      await dialog.dismiss();
    });

    await page.goto('/auth/login');

    const maliciousInput = '<script>alert("xss")</script>';
    await page.fill('#login-username', maliciousInput);
    await page.fill('#login-password', 'whatever');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.locator('[data-sonner-toast]')).toBeVisible();

    // 脚本不应被执行；输入框原样保存文本即可
    expect(dialogTriggered).toBe(false);
    await expect(page.locator('#login-username')).toHaveValue(maliciousInput);
  });

  test('API 响应应设置正确的安全头', async ({ request }) => {
    const response = await request.get(`${API_BASE_URL}/health/live`);

    // 检查安全头
    const headers = response.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBeDefined();
  });


  test('用户昵称中的脚本应被转义显示', async ({ page, request }) => {
    let dialogTriggered = false;
    page.on('dialog', async (dialog) => {
      dialogTriggered = true;
      await dialog.dismiss();
    });

    const username = `xss_user_${Date.now()}`;
    const payload = '<img src=x onerror="alert(1)">';
    const login = await request.post(`${API_BASE_URL}/auth/login`, {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    });
    expect(login.status()).toBe(200);
    const token = (await login.json()).data.accessToken as string;
    const headers = { Authorization: `Bearer ${token}` };

    const created = await request.post(`${API_BASE_URL}/sys-users`, {
      headers,
      data: {
        username,
        nickname: payload,
        password: 'Str0ngPass123',
      },
    });
    expect(created.status()).toBe(201);
    const userId = (await created.json()).data.userId as string;

    try {
      await loginAs(page);
      await page.goto('/system/users');
      await expect(
        page.getByRole('main').locator('[data-slot="card-title"]'),
      ).toContainText('用户管理', { timeout: 10_000 });

      await page.getByPlaceholder('搜索用户名/昵称...').fill(username);
      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: username });
      await expect(row).toContainText(payload);
      expect(dialogTriggered).toBe(false);
    } finally {
      await request.delete(`${API_BASE_URL}/sys-users/${userId}`, { headers });
    }
  });
});
