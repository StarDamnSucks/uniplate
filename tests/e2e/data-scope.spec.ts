import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  apiAssignRoleMenus,
  apiCreateDept,
  apiCreateRole,
  apiCreateUser,
  apiDeleteDept,
  apiDeleteRole,
  apiDeleteUser,
  apiFindMenuIdsByPermissions,
  apiListUsers,
  apiLogin,
  authHeaders,
} from "./helpers/api";
import { searchAndWait, uniqueId, waitForApiResponse } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

/** 数据权限测试创建的资源，测试结束后统一清理 */
const createdDeptIds: string[] = [];
const createdRoleIds: string[] = [];
const createdUserIds: string[] = [];

const PASSWORD = "Str0ngPass123";

test.describe("多角色数据权限测试", () => {
  test.beforeEach(async ({ request }) => {
    await apiLogin(request);
  });

  test.afterEach(async ({ request }) => {
    const token = await apiLogin(request);
    for (const userId of createdUserIds.splice(0)) {
      await apiDeleteUser(request, token, userId);
    }
    for (const roleId of createdRoleIds.splice(0)) {
      await apiDeleteRole(request, token, roleId);
    }
    for (const deptId of createdDeptIds.splice(0).reverse()) {
      await apiDeleteDept(request, token, deptId);
    }
  });

  test(
    "level 3 本部门数据 — 只能看到同部门用户",
    { tag: ["@rbac", "@datascope", "@slow"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const deptAName = `E2E本部门A_${suffix}`;
      const deptBName = `E2E本部门B_${suffix}`;
      const peerName = uniqueId("ds3_peer");
      const otherName = uniqueId("ds3_other");
      const selfName = uniqueId("ds3_self");

      const deptA = await apiCreateDept(request, token, {
        deptName: deptAName,
        parentId: "0",
        orderNum: 10,
      });
      createdDeptIds.push(deptA.deptId);
      const deptB = await apiCreateDept(request, token, {
        deptName: deptBName,
        parentId: "0",
        orderNum: 20,
      });
      createdDeptIds.push(deptB.deptId);

      const role = await apiCreateRole(request, token, {
        roleName: `数据权限本部门_${suffix}`,
        roleKey: `ds3_${suffix}`,
        roleSort: 50,
        dataScope: 3,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const peer = await apiCreateUser(request, token, {
        username: peerName,
        nickname: "本部门同部门用户",
        password: PASSWORD,
        deptId: deptA.deptId,
      });
      createdUserIds.push(peer.userId);
      const other = await apiCreateUser(request, token, {
        username: otherName,
        nickname: "本部门其他部门用户",
        password: PASSWORD,
        deptId: deptB.deptId,
      });
      createdUserIds.push(other.userId);
      const self = await apiCreateUser(request, token, {
        username: selfName,
        nickname: "本部门测试用户",
        password: PASSWORD,
        deptId: deptA.deptId,
        roleIds: [role.roleId],
      });
      createdUserIds.push(self.userId);

      // 独立 oracle：受限用户调用 API 时，其他部门用户必须被过滤掉
      const selfToken = await apiLogin(request, selfName, PASSWORD);
      const otherResult = await apiListUsers(request, selfToken, {
        username: otherName,
      });
      expect(otherResult.total).toBe(0);
      const peerResult = await apiListUsers(request, selfToken, {
        username: peerName,
      });
      expect(peerResult.total).toBe(1);
      expect(peerResult.rows[0]?.username).toBe(peerName);

      await loginAs(page, { username: selfName, password: PASSWORD });
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await searchAndWait(page, "搜索用户名/昵称...", otherName, "/sys-users");
      await expect(
        page.getByText("未找到匹配用户，试试清空筛选"),
      ).toBeVisible();

      await searchAndWait(page, "搜索用户名/昵称...", peerName, "/sys-users");
      await expect(page.getByRole("table").getByText(peerName)).toBeVisible({
        timeout: 20_000,
      });

      const clearResponse = waitForApiResponse(page, "/sys-users");
      await page.getByRole("button", { name: "清空筛选" }).click();
      await clearResponse;
      await expect(page.getByRole("table").getByText(selfName)).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByRole("table").getByText("admin", { exact: true }),
      ).toHaveCount(0);
    },
  );

  test(
    "level 2 自定义数据范围未分配部门时应拒绝全部数据",
    { tag: ["@rbac", "@datascope", "@slow"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const deptAName = `E2E自定义A_${suffix}`;
      const deptBName = `E2E自定义B_${suffix}`;
      const username = uniqueId("ds2_user");

      const deptA = await apiCreateDept(request, token, {
        deptName: deptAName,
        parentId: "0",
        orderNum: 10,
      });
      createdDeptIds.push(deptA.deptId);
      const deptB = await apiCreateDept(request, token, {
        deptName: deptBName,
        parentId: "0",
        orderNum: 20,
      });
      createdDeptIds.push(deptB.deptId);

      const role = await apiCreateRole(request, token, {
        roleName: `自定义数据权限_${suffix}`,
        roleKey: `ds2_${suffix}`,
        roleSort: 50,
        dataScope: 2,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "自定义权限测试用户",
        password: PASSWORD,
        deptId: deptA.deptId,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      // fail-closed：未配置自定义部门时，API 必须返回 0 条
      const userToken = await apiLogin(request, username, PASSWORD);
      const result = await apiListUsers(request, userToken);
      expect(result.total).toBe(0);
      expect(result.rows).toHaveLength(0);

      await loginAs(page, { username, password: PASSWORD });
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await expect(page.getByText("暂无用户数据")).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByRole("table").getByText(username, { exact: true }),
      ).toHaveCount(0);
    },
  );

  test(
    "level 5 仅本人数据 — 用户只能看到自己的记录",
    { tag: ["@rbac", "@datascope", "@slow"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const otherName = uniqueId("ds5_other");
      const selfName = uniqueId("ds5_self");

      const other = await apiCreateUser(request, token, {
        username: otherName,
        nickname: "仅本人其他用户",
        password: PASSWORD,
      });
      createdUserIds.push(other.userId);

      const role = await apiCreateRole(request, token, {
        roleName: `仅本人数据权限_${suffix}`,
        roleKey: `ds5_${suffix}`,
        roleSort: 50,
        dataScope: 5,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const self = await apiCreateUser(request, token, {
        username: selfName,
        nickname: "仅本人测试用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(self.userId);

      // 独立 oracle：total 必须恰好是 1，且只包含自己
      const selfToken = await apiLogin(request, selfName, PASSWORD);
      const result = await apiListUsers(request, selfToken, {
        pageSize: 100,
      });
      expect(result.total).toBe(1);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]?.userId).toBe(self.userId);
      expect(result.rows[0]?.username).toBe(selfName);

      await loginAs(page, { username: selfName, password: PASSWORD });
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await expect(
        page.locator('[data-slot="table-body"] [data-slot="table-row"]'),
      ).toHaveCount(1);
      await expect(
        page.getByRole("table").getByText(selfName, { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("table").getByText(otherName, { exact: true }),
      ).toHaveCount(0);

      await searchAndWait(page, "搜索用户名/昵称...", otherName, "/sys-users");
      await expect(
        page.getByText("未找到匹配用户，试试清空筛选"),
      ).toBeVisible();
      await expect(
        page.getByRole("table").getByText(otherName, { exact: true }),
      ).toHaveCount(0);
    },
  );

  test(
    "level 4 本部门及以下 — 子部门可见、兄弟部门不可见",
    { tag: ["@rbac", "@datascope", "@slow"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const parentDeptName = `E2E父部门_${suffix}`;
      const childDeptName = `E2E子部门_${suffix}`;
      const otherDeptName = `E2E兄弟部门_${suffix}`;
      const parentUserName = uniqueId("ds4_parent");
      const childUserName = uniqueId("ds4_child");
      const otherUserName = uniqueId("ds4_other");

      const parentDept = await apiCreateDept(request, token, {
        deptName: parentDeptName,
        parentId: "0",
        orderNum: 10,
      });
      createdDeptIds.push(parentDept.deptId);
      const childDept = await apiCreateDept(request, token, {
        deptName: childDeptName,
        parentId: parentDept.deptId,
        orderNum: 20,
      });
      createdDeptIds.push(childDept.deptId);
      const otherDept = await apiCreateDept(request, token, {
        deptName: otherDeptName,
        parentId: "0",
        orderNum: 30,
      });
      createdDeptIds.push(otherDept.deptId);

      const role = await apiCreateRole(request, token, {
        roleName: `本部门及以下_${suffix}`,
        roleKey: `ds4_${suffix}`,
        roleSort: 50,
        dataScope: 4,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const childUser = await apiCreateUser(request, token, {
        username: childUserName,
        nickname: "子部门用户",
        password: PASSWORD,
        deptId: childDept.deptId,
      });
      createdUserIds.push(childUser.userId);
      const otherUser = await apiCreateUser(request, token, {
        username: otherUserName,
        nickname: "兄弟部门用户",
        password: PASSWORD,
        deptId: otherDept.deptId,
      });
      createdUserIds.push(otherUser.userId);
      const parentUser = await apiCreateUser(request, token, {
        username: parentUserName,
        nickname: "父部门用户",
        password: PASSWORD,
        deptId: parentDept.deptId,
        roleIds: [role.roleId],
      });
      createdUserIds.push(parentUser.userId);

      const parentToken = await apiLogin(request, parentUserName, PASSWORD);
      const childResult = await apiListUsers(request, parentToken, {
        username: childUserName,
      });
      expect(childResult.total).toBe(1);
      const otherResult = await apiListUsers(request, parentToken, {
        username: otherUserName,
      });
      expect(otherResult.total).toBe(0);

      await loginAs(page, { username: parentUserName, password: PASSWORD });
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await searchAndWait(
        page,
        "搜索用户名/昵称...",
        childUserName,
        "/sys-users",
      );
      await expect(
        page.getByRole("table").getByText(childUserName),
      ).toBeVisible();

      await searchAndWait(
        page,
        "搜索用户名/昵称...",
        otherUserName,
        "/sys-users",
      );
      await expect(
        page.getByText("未找到匹配用户，试试清空筛选"),
      ).toBeVisible();
      await expect(
        page.getByRole("table").getByText(otherUserName, { exact: true }),
      ).toHaveCount(0);
    },
  );

  test(
    "level 3 写操作数据权限 — 可改同部门、不可改其他部门",
    { tag: ["@rbac", "@datascope", "@security"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const deptAName = `E2E写权限A_${suffix}`;
      const deptBName = `E2E写权限B_${suffix}`;
      const selfName = uniqueId("ds_write_self");
      const peerName = uniqueId("ds_write_peer");
      const victimName = uniqueId("ds_write_victim");

      const deptA = await apiCreateDept(request, token, {
        deptName: deptAName,
        parentId: "0",
        orderNum: 10,
      });
      createdDeptIds.push(deptA.deptId);
      const deptB = await apiCreateDept(request, token, {
        deptName: deptBName,
        parentId: "0",
        orderNum: 20,
      });
      createdDeptIds.push(deptB.deptId);

      const role = await apiCreateRole(request, token, {
        roleName: `写权限角色_${suffix}`,
        roleKey: `ds_write_${suffix}`,
        roleSort: 50,
        dataScope: 3,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
        "system:user:edit",
        "system:user:remove",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const peer = await apiCreateUser(request, token, {
        username: peerName,
        nickname: "同部门可编辑用户",
        password: PASSWORD,
        deptId: deptA.deptId,
      });
      createdUserIds.push(peer.userId);
      const victim = await apiCreateUser(request, token, {
        username: victimName,
        nickname: "跨部门不可编辑用户",
        password: PASSWORD,
        deptId: deptB.deptId,
      });
      createdUserIds.push(victim.userId);
      const self = await apiCreateUser(request, token, {
        username: selfName,
        nickname: "写权限测试用户",
        password: PASSWORD,
        deptId: deptA.deptId,
        roleIds: [role.roleId],
      });
      createdUserIds.push(self.userId);

      const selfToken = await apiLogin(request, selfName, PASSWORD);
      const headers = authHeaders(selfToken);

      // 正向：同部门用户允许修改
      const allowed = await request.patch(
        `${E2E_API_URL}/sys-users/${peer.userId}`,
        { headers, data: { nickname: "同部门已修改" } },
      );
      expect(allowed.status()).toBe(200);

      // 反向：其他部门用户修改/删除都应 404，且不得发生任何变更
      const forbiddenPatch = await request.patch(
        `${E2E_API_URL}/sys-users/${victim.userId}`,
        { headers, data: { nickname: "被越权修改" } },
      );
      expect(forbiddenPatch.status()).toBe(404);

      const forbiddenDelete = await request.delete(
        `${E2E_API_URL}/sys-users/${victim.userId}`,
        { headers },
      );
      expect(forbiddenDelete.status()).toBe(404);

      const victimAfter = await apiListUsers(request, token, {
        username: victimName,
      });
      expect(victimAfter.total).toBe(1);
      expect(victimAfter.rows[0]?.nickname).toBe("跨部门不可编辑用户");

      // 正向：同部门用户允许删除
      const allowedDelete = await request.delete(
        `${E2E_API_URL}/sys-users/${peer.userId}`,
        { headers },
      );
      expect(allowedDelete.status()).toBe(200);
    },
  );
});
