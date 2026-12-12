import { test, expect } from '../shared/fixtures/base';

import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from '../shared/e2e-env';
import { API_BASE_URL } from './api-url';

test.describe('SQL 注入防护', () => {
  test('登录接口应防止 SQL 注入', async ({ request }) => {
    const maliciousInputs = [
      "' OR '1'='1",
      "admin'--",
      "1; DROP TABLE sys_user--",
      "' UNION SELECT * FROM sys_user--",
    ];

    for (const input of maliciousInputs) {
      const response = await request.post(`${API_BASE_URL}/auth/login`, {
        data: {
          username: input,
          // 使用长度合法的密码，确保请求通过 DTO 校验进入 Service
          password: 'ValidPass123',
        },
      });

      // 应该返回 401 或 400，而不是 500
      expect([400, 401]).toContain(response.status());

      const body = await response.json();
      // 不应该暴露数据库错误
      expect(body.message).not.toContain('SQL');
      expect(body.message).not.toContain('syntax');
    }
  });

  test('用户列表接口应防止 SQL 注入', async ({ request }) => {
    const maliciousInputs = [
      "' OR '1'='1",
      "1; DROP TABLE sys_user--",
    ];

    // 先登录获取 token
    const loginResponse = await request.post(`${API_BASE_URL}/auth/login`, {
      data: {
        username: E2E_ADMIN_USERNAME,
        password: E2E_ADMIN_PASSWORD,
      },
    });
    const { accessToken } = (await loginResponse.json()).data;

    for (const input of maliciousInputs) {
      const response = await request.get(`${API_BASE_URL}/sys-users`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        params: {
          username: input,
        },
      });

      // 恶意输入不得命中数据，也不得导致 500
      expect(response.status()).toBe(200);
      const body = await response.json();
      expect(body.data.total).toBe(0);
      expect(body.data.rows).toEqual([]);
    }

    // 注入尝试后表仍然可用
    const after = await request.get(`${API_BASE_URL}/sys-users`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { pageNum: 1, pageSize: 1 },
    });
    expect(after.status()).toBe(200);
    expect((await after.json()).data.total).toBeGreaterThan(0);
  });
});
