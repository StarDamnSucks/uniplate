import { test, expect } from "./fixtures/base";
import {
  apiCreateDept,
  apiCreateMenu,
  apiCreateUser,
  apiDeleteDept,
  apiDeleteMenu,
  apiDeleteUser,
  apiListUsers,
  apiLogin,
  authHeaders,
} from "./helpers/api";
import { uniqueId } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

const PASSWORD = "Str0ngPass123";

test.describe("树结构与批量操作边界", () => {
  test(
    "部门树循环引用与含子节点/用户删除应被拒绝",
    { tag: ["@integrity", "@tree"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const parent = await apiCreateDept(request, token, {
        deptName: `E2E树父部门_${suffix}`,
        parentId: "0",
      });
      const child = await apiCreateDept(request, token, {
        deptName: `E2E树子部门_${suffix}`,
        parentId: parent.deptId,
      });
      const username = uniqueId("tree_user");
      const user = await apiCreateUser(request, token, {
        username,
        nickname: "树边界用户",
        password: PASSWORD,
        deptId: child.deptId,
      });

      try {
        const selfParent = await request.patch(
          `${E2E_API_URL}/sys-depts/${parent.deptId}`,
          { headers: authHeaders(token), data: { parentId: parent.deptId } },
        );
        expect(selfParent.status()).toBe(400);

        const descendantParent = await request.patch(
          `${E2E_API_URL}/sys-depts/${parent.deptId}`,
          { headers: authHeaders(token), data: { parentId: child.deptId } },
        );
        expect(descendantParent.status()).toBe(400);

        const deleteParent = await request.delete(
          `${E2E_API_URL}/sys-depts/${parent.deptId}`,
          { headers: authHeaders(token) },
        );
        expect(deleteParent.status()).toBe(409);

        // 子部门下仍有用户时不允许删除
        const deleteChildWithUser = await request.delete(
          `${E2E_API_URL}/sys-depts/${child.deptId}`,
          { headers: authHeaders(token) },
        );
        expect(deleteChildWithUser.status()).toBe(409);

        // 不存在的父部门
        const missingParent = await request.post(
          `${E2E_API_URL}/sys-depts`,
          {
            headers: authHeaders(token),
            data: {
              deptName: `E2E孤立部门_${suffix}`,
              parentId: "999999999",
            },
          },
        );
        expect(missingParent.status()).toBe(400);
      } finally {
        await apiDeleteUser(request, token, user.userId);
        await apiDeleteDept(request, token, child.deptId);
        await apiDeleteDept(request, token, parent.deptId);
      }
    },
  );

  test(
    "菜单树循环引用与含子节点删除应被拒绝",
    { tag: ["@integrity", "@tree"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const parent = await apiCreateMenu(request, token, {
        menuName: `E2E目录_${suffix}`,
        menuType: 0,
        parentId: "0",
      });
      const child = await apiCreateMenu(request, token, {
        menuName: `E2E子菜单_${suffix}`,
        menuType: 1,
        parentId: parent.menuId,
      });

      try {
        const selfParent = await request.patch(
          `${E2E_API_URL}/sys-menus/${parent.menuId}`,
          { headers: authHeaders(token), data: { parentId: parent.menuId } },
        );
        expect(selfParent.status()).toBe(400);

        const descendantParent = await request.patch(
          `${E2E_API_URL}/sys-menus/${parent.menuId}`,
          { headers: authHeaders(token), data: { parentId: child.menuId } },
        );
        expect(descendantParent.status()).toBe(400);

        const deleteParent = await request.delete(
          `${E2E_API_URL}/sys-menus/${parent.menuId}`,
          { headers: authHeaders(token) },
        );
        expect(deleteParent.status()).toBe(409);
      } finally {
        await apiDeleteMenu(request, token, child.menuId);
        await apiDeleteMenu(request, token, parent.menuId);
      }
    },
  );

  test(
    "用户批量删除/状态更新的边界校验",
    { tag: ["@integrity", "@batch"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const headers = authHeaders(token);
      const username = uniqueId("batch_boundary");
      const user = await apiCreateUser(request, token, {
        username,
        nickname: "批量边界用户",
        password: PASSWORD,
      });

      try {
        const empty = await request.delete(`${E2E_API_URL}/sys-users/batch`, {
          headers,
          data: { ids: [] },
        });
        expect(empty.status()).toBe(400);

        const invalid = await request.delete(
          `${E2E_API_URL}/sys-users/batch`,
          { headers, data: { ids: ["abc"] } },
        );
        expect(invalid.status()).toBe(400);

        const tooMany = await request.delete(`${E2E_API_URL}/sys-users/batch`, {
          headers,
          data: {
            ids: Array.from({ length: 101 }, (_, index) => String(index + 2)),
          },
        });
        expect(tooMany.status()).toBe(400);

        // 含不存在 ID 时整批拒绝，已有用户不能被删除
        const partial = await request.delete(`${E2E_API_URL}/sys-users/batch`, {
          headers,
          data: { ids: [user.userId, "999999999999"] },
        });
        expect(partial.status()).toBe(404);
        const stillThere = await apiListUsers(request, token, { username });
        expect(stillThere.total).toBe(1);

        const emptyStatus = await request.patch(
          `${E2E_API_URL}/sys-users/batch/status`,
          { headers, data: { ids: [], status: 0 } },
        );
        expect(emptyStatus.status()).toBe(400);

        const invalidStatus = await request.patch(
          `${E2E_API_URL}/sys-users/batch/status`,
          { headers, data: { ids: [user.userId], status: 2 } },
        );
        expect(invalidStatus.status()).toBe(400);

        const disableSelf = await request.patch(
          `${E2E_API_URL}/sys-users/batch/status`,
          { headers, data: { ids: ["1"], status: 0 } },
        );
        expect(disableSelf.status()).toBe(400);
      } finally {
        await apiDeleteUser(request, token, user.userId);
      }
    },
  );
});
