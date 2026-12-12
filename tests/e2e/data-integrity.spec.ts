import { test, expect } from "./fixtures/base";
import {
  apiCreateDept,
  apiCreateRole,
  apiCreateUser,
  apiDeleteDept,
  apiDeleteRole,
  apiDeleteUser,
  apiLogin,
} from "./helpers/api";
import { uniqueId } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

const PASSWORD = "Str0ngPass123";

test.describe("数据完整性与唯一约束", () => {
  test(
    "软删除后可用同名/同键重建",
    { tag: ["@integrity", "@slow"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();

      // 用户名
      const username = uniqueId("recreate_user");
      const user1 = await apiCreateUser(request, token, {
        username,
        nickname: "软删除重建用户1",
        password: PASSWORD,
      });
      await apiDeleteUser(request, token, user1.userId);
      const user2 = await apiCreateUser(request, token, {
        username,
        nickname: "软删除重建用户2",
        password: PASSWORD,
      });
      expect(user2.userId).not.toBe(user1.userId);
      await apiDeleteUser(request, token, user2.userId);

      // 角色标识
      const roleKey = `recreate_${suffix}`;
      const role1 = await apiCreateRole(request, token, {
        roleName: `软删除重建角色1_${suffix}`,
        roleKey,
        dataScope: 5,
      });
      await apiDeleteRole(request, token, role1.roleId);
      const role2 = await apiCreateRole(request, token, {
        roleName: `软删除重建角色2_${suffix}`,
        roleKey,
        dataScope: 5,
      });
      await apiDeleteRole(request, token, role2.roleId);

      // 同级部门名称
      const deptName = `E2E软删除重建部门_${suffix}`;
      const dept1 = await apiCreateDept(request, token, {
        deptName,
        parentId: "0",
      });
      await apiDeleteDept(request, token, dept1.deptId);
      const dept2 = await apiCreateDept(request, token, {
        deptName,
        parentId: "0",
      });
      await apiDeleteDept(request, token, dept2.deptId);
    },
  );

  test(
    "用户名/角色标识大小写不敏感唯一",
    { tag: ["@integrity"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const lower = `case_${suffix}`;
      const upper = `CASE_${suffix}`;

      const user = await apiCreateUser(request, token, {
        username: lower,
        nickname: "大小写唯一用户",
        password: PASSWORD,
      });
      try {
        const dupUser = await request.post(`${E2E_API_URL}/sys-users`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            username: upper,
            nickname: "大小写重复用户",
            password: PASSWORD,
          },
        });
        expect(dupUser.status()).toBe(409);
      } finally {
        await apiDeleteUser(request, token, user.userId);
      }

      const role = await apiCreateRole(request, token, {
        roleName: `大小写角色_${suffix}`,
        roleKey: lower,
        dataScope: 5,
      });
      try {
        const dupRole = await request.post(`${E2E_API_URL}/sys-roles`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            roleName: `大小写重复角色_${suffix}`,
            roleKey: upper,
            dataScope: 5,
          },
        });
        expect(dupRole.status()).toBe(409);
      } finally {
        await apiDeleteRole(request, token, role.roleId);
      }

    },
  );

  test(
    "同级部门名称重复应被拒绝",
    { tag: ["@integrity"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const deptName = `E2E重复部门_${Date.now()}`;
      const dept = await apiCreateDept(request, token, {
        deptName,
        parentId: "0",
      });

      try {
        const duplicate = await request.post(`${E2E_API_URL}/sys-depts`, {
          headers: { Authorization: `Bearer ${token}` },
          data: { deptName, parentId: "0" },
        });
        expect([400, 409]).toContain(duplicate.status());
      } finally {
        await apiDeleteDept(request, token, dept.deptId);
      }
    },
  );

  test(
    "非法 BigInt 路径参数应返回 400",
    { tag: ["@integrity"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const headers = { Authorization: `Bearer ${token}` };

      for (const id of ["abc", "-1", "0", "999999999999999999999999"]) {
        const response = await request.get(`${E2E_API_URL}/sys-users/${id}`, {
          headers,
        });
        expect([400, 404]).toContain(response.status());

        const patchResponse = await request.patch(
          `${E2E_API_URL}/sys-users/${id}`,
          { headers, data: { nickname: "非法 ID" } },
        );
        expect([400, 404]).toContain(patchResponse.status());

        const removeResponse = await request.delete(
          `${E2E_API_URL}/sys-users/${id}`,
          { headers },
        );
        expect([400, 404]).toContain(removeResponse.status());
      }
    },
  );
});
