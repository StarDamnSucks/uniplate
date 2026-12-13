import { createHmac } from 'node:crypto';
import { test, expect } from '../shared/fixtures/base';

import {
  E2E_ADMIN_PASSWORD,
  E2E_JWT_SECRET,
} from '../shared/e2e-env';
import { apiFindMenuIdByPermission } from '../shared/helpers/api';
import { API_BASE_URL } from './api-url';

/**
 * 用 E2E 密钥签发一个真实过期（exp 已过）的 HS256 Token。
 *
 * 旧用例使用签名非法的 Token，只覆盖了签名验证分支，永远到不了过期分支。
 */
function signExpiredAccessToken(): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({
    sub: '1',
    username: 'admin',
    tokenType: 'access',
    isAdmin: true,
    iat: now - 3600,
    exp: now - 1800,
    iss: 'uniplate',
    aud: 'uniplate-admin',
  });
  const signature = createHmac('sha256', E2E_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

test.describe('认证绕过防护', () => {
  test('应拒绝无 Token 的受保护请求', async ({ request }) => {
    const protectedEndpoints = [
      `${API_BASE_URL}/sys-users`,
      `${API_BASE_URL}/sys-roles`,
      `${API_BASE_URL}/sys-menus/tree`,
      `${API_BASE_URL}/sys-depts`,
    ];

    for (const endpoint of protectedEndpoints) {
      const response = await request.get(endpoint);
      expect(response.status()).toBe(401);
    }
  });

  test('应拒绝过期 Token', async ({ request }) => {
    const expiredToken = signExpiredAccessToken();

    const response = await request.get(`${API_BASE_URL}/sys-users`, {
      headers: {
        Authorization: `Bearer ${expiredToken}`,
      },
    });

    expect(response.status()).toBe(401);
  });

  test('应拒绝篡改的 Token', async ({ request }) => {
    // 使用一个被篡改的 Token
    const tamperedToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIiwidXNlcm5hbWUiOiJhZG1pbiIsImlhdCI6MTYwMDAwMDAwMCwiZXhwIjoxOTAwMDAwMDAwfQ.tampered-signature';

    const response = await request.get(`${API_BASE_URL}/sys-users`, {
      headers: {
        Authorization: `Bearer ${tamperedToken}`,
      },
    });

    expect(response.status()).toBe(401);
  });
});

test.describe('越权防护', () => {
  const createdRoleIds: string[] = [];
  const createdUserIds: string[] = [];

  test.afterEach(async ({ request }) => {
    const login = await request.post(`${API_BASE_URL}/auth/login`, {
      data: { username: 'admin', password: E2E_ADMIN_PASSWORD },
    });
    if (!login.ok()) return;
    const token = (await login.json()).data.accessToken as string;
    for (const userId of createdUserIds.splice(0)) {
      await request.delete(`${API_BASE_URL}/sys-users/${userId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
    for (const roleId of createdRoleIds.splice(0)) {
      await request.delete(`${API_BASE_URL}/sys-roles/${roleId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('拥有 user:edit+reset 的非超管不能重置超管密码', async ({ request }) => {    const adminPassword = E2E_ADMIN_PASSWORD;
    const adminLogin = await request.post(`${API_BASE_URL}/auth/login`, {
      data: { username: 'admin', password: adminPassword },
    });
    expect(adminLogin.ok()).toBe(true);
    const adminToken = (await adminLogin.json()).data.accessToken as string;

    const editMenuId = await apiFindMenuIdByPermission(
      request,
      adminToken,
      'system:user:edit',
    );
    const resetMenuId = await apiFindMenuIdByPermission(
      request,
      adminToken,
      'system:user:reset',
    );

    const suffix = Date.now();
    const roleResponse = await request.post(`${API_BASE_URL}/sys-roles`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        roleName: `sec_role_${suffix}`.slice(0, 32),
        roleKey: `sec_role_${suffix}`,
        dataScope: 1,
      },
    });
    expect(roleResponse.ok()).toBe(true);
    const roleId = (await roleResponse.json()).data.roleId as string;
    createdRoleIds.push(roleId);

    const assignResponse = await request.put(
      `${API_BASE_URL}/sys-roles/${roleId}/menus`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { menuIds: [editMenuId, resetMenuId] },
      },
    );
    expect(assignResponse.ok()).toBe(true);

    const username = `sec_user_${suffix}`;
    const userResponse = await request.post(`${API_BASE_URL}/sys-users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        username,
        nickname: 'SecUser',
        password: 'SecUser123',
        roleIds: [roleId],
      },
    });
    expect(userResponse.ok()).toBe(true);
    createdUserIds.push((await userResponse.json()).data.userId as string);

    const firstLogin = await request.post(`${API_BASE_URL}/auth/login`, {
      data: { username, password: 'SecUser123' },
    });
    expect(firstLogin.ok()).toBe(true);
    const firstToken = (await firstLogin.json()).data.accessToken as string;

    const changePassword = await request.post(
      `${API_BASE_URL}/auth/change-password`,
      {
        headers: { Authorization: `Bearer ${firstToken}` },
        data: { oldPassword: 'SecUser123', newPassword: 'SecUser234' },
      },
    );
    expect(changePassword.ok()).toBe(true);

    const secondLogin = await request.post(`${API_BASE_URL}/auth/login`, {
      data: { username, password: 'SecUser234' },
    });
    expect(secondLogin.ok()).toBe(true);
    const userToken = (await secondLogin.json()).data.accessToken as string;

    const attack = await request.patch(`${API_BASE_URL}/sys-users/1/password`, {
      headers: { Authorization: `Bearer ${userToken}` },
      data: { password: 'Attacker123' },
    });

    expect(attack.status()).toBe(403);
    expect((await attack.json()).message).toContain('超级管理员');
  });
});
