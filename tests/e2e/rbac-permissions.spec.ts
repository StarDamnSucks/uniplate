import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  apiAssignRoleMenus,
  apiCreateRole,
  apiCreateUser,
  apiDeleteRole,
  apiDeleteUser,
  apiFindMenuIdsByPermissions,
  apiListUsers,
  apiLogin,
  authHeaders,
} from "./helpers/api";
import {
  clickDropdownMenuItem,
  searchAndWait,
  uniqueId,
} from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

const createdRoleIds: string[] = [];
const createdUserIds: string[] = [];
const PASSWORD = "Str0ngPass123";

test.describe("RBAC 权限测试", () => {
  test.afterEach(async ({ request }) => {
    const token = await apiLogin(request);
    for (const userId of createdUserIds.splice(0)) {
      await apiDeleteUser(request, token, userId);
    }
    for (const roleId of createdRoleIds.splice(0)) {
      await apiDeleteRole(request, token, roleId);
    }
  });

  test(
    "仅查看权限用户可看列表，但无新建/操作按钮",
    { tag: ["@rbac", "@edge"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const username = uniqueId("viewonly");

      const role = await apiCreateRole(request, token, {
        roleName: `仅查看角色_${suffix}`,
        roleKey: `viewonly_${suffix}`,
        roleSort: 99,
        dataScope: 1,
      });
      createdRoleIds.push(role.roleId);
      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "仅查看测试用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      await loginAs(page, { username, password: PASSWORD });
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      // 有 system:user:list：列表必须真实加载出数据
      await expect(
        page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .first(),
      ).toBeVisible({ timeout: 20_000 });

      // 没有 add/remove/edit 权限：按钮与行操作菜单必须完全隐藏
      await expect(
        page.getByRole("button", { name: /新建用户/ }),
      ).not.toBeVisible();
      await expect(page.getByRole("button", { name: /的操作$/ })).toHaveCount(
        0,
      );
    },
  );

  test(
    "无权限角色发起写请求返回 403 且数据未变",
    { tag: ["@rbac", "@edge"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const username = uniqueId("forbidden");
      const attemptedName = uniqueId("forbidden_target");

      const role = await apiCreateRole(request, token, {
        roleName: `无权限角色_${suffix}`,
        roleKey: `noperm_${suffix}`,
        roleSort: 99,
        dataScope: 1,
      });
      createdRoleIds.push(role.roleId);

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "403 测试用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      const limitedToken = await apiLogin(request, username, PASSWORD);
      const headers = authHeaders(limitedToken);

      // 读接口同样应被拒绝（角色没有任何菜单权限）
      const listResponse = await request.get(`${E2E_API_URL}/sys-users`, {
        headers,
      });
      expect(listResponse.status()).toBe(403);

      const createResponse = await request.post(`${E2E_API_URL}/sys-users`, {
        headers,
        data: {
          username: attemptedName,
          nickname: "权限绕过尝试",
          password: PASSWORD,
        },
      });
      expect(createResponse.status()).toBe(403);

      const deleteResponse = await request.delete(
        `${E2E_API_URL}/sys-users/${user.userId}`,
        { headers },
      );
      expect(deleteResponse.status()).toBe(403);

      const updateResponse = await request.patch(`${E2E_API_URL}/sys-users/1`, {
        headers,
        data: { nickname: "被越权修改" },
      });
      expect(updateResponse.status()).toBe(403);

      // 独立 oracle：越权尝试不能产生任何数据变更
      const created = await apiListUsers(request, token, {
        username: attemptedName,
      });
      expect(created.total).toBe(0);
      const admin = await apiListUsers(request, token, { username: "admin" });
      expect(admin.total).toBe(1);
      expect(admin.rows[0]?.nickname).toBe("管理员");
    },
  );

  test(
    "无任何权限的用户访问受限页面显示无权访问",
    { tag: ["@rbac", "@edge"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const username = uniqueId("rbac_user");

      const role = await apiCreateRole(request, token, {
        roleName: `普通受限角色_${suffix}`,
        roleKey: `limited_${suffix}`,
        roleSort: 99,
        dataScope: 1,
      });
      createdRoleIds.push(role.roleId);

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "RBAC 受限用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      await loginAs(page, { username, password: PASSWORD });
      await expect(page).toHaveURL(/\/dashboard/);

      // 侧边栏不应出现未授权的系统菜单入口
      await expect(page.getByRole("link", { name: "用户管理" })).toHaveCount(0);

      await page.goto("/system/users");
      await expect(page.getByText("无权访问")).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByText("当前账号没有访问该页面的权限，请联系管理员。"),
      ).toBeVisible();
    },
  );

  test(
    "分配菜单对话框只授予指定权限并在登录后生效",
    { tag: ["@rbac", "@integration", "@slow"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const roleName = `菜单分配角色_${suffix}`;
      const username = uniqueId("rbac_flow");

      const role = await apiCreateRole(request, token, {
        roleName,
        roleKey: `menuassign_${suffix}`,
        roleSort: 50,
        dataScope: 1,
      });
      createdRoleIds.push(role.roleId);

      await loginAs(page);
      await page.goto("/system/roles");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("角色管理", { timeout: 20_000 });

      await searchAndWait(page, "搜索角色名称", roleName, "/sys-roles");
      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: roleName });
      await row.getByRole("button", { name: `操作 ${roleName}` }).click();
      await clickDropdownMenuItem(page, "分配菜单");

      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("分配菜单权限");

      // 只勾选“用户管理”菜单，随后取消它级联选中的 4 个按钮权限
      const userMenuCheckbox = dialog.getByRole("checkbox", {
        name: /用户管理/,
      });
      await expect(userMenuCheckbox).toBeVisible({ timeout: 20_000 });
      await userMenuCheckbox.check();

      const checkedButtons = dialog.getByRole("checkbox", {
        name: /按钮/,
        checked: true,
      });
      for (let i = (await checkedButtons.count()) - 1; i >= 0; i -= 1) {
        await checkedButtons.nth(i).uncheck();
      }

      await dialog.getByRole("button", { name: "保存权限" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "菜单权限分配成功" }),
      ).toBeVisible({ timeout: 20_000 });

      // 独立 oracle：角色最终只有“用户管理”菜单，没有按钮权限
      const expectedMenuIds = await apiFindMenuIdsByPermissions(
        request,
        token,
        ["system:user:list"],
      );
      const roleMenusResponse = await request.get(
        `${E2E_API_URL}/sys-roles/${role.roleId}/menus`,
        { headers: authHeaders(token) },
      );
      expect(roleMenusResponse.status()).toBe(200);
      const roleMenus = (await roleMenusResponse.json()).data as string[];
      // 前端会为叶子菜单补齐祖先目录，保证侧栏能显示该菜单
      expect([...roleMenus].sort()).toEqual([...expectedMenuIds].sort());

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "菜单分配测试用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      await page.context().clearCookies();
      await loginAs(page, { username, password: PASSWORD });
      await expect(page.locator('[data-slot="sidebar-content"]')).toContainText(
        "用户管理",
      );

      await page.goto("/system/users");
      await expect(
        page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        page.getByRole("button", { name: /新建用户/ }),
      ).not.toBeVisible();
    },
  );

  test(
    "角色菜单变更后权限缓存立即失效（无需重新登录）",
    { tag: ["@rbac", "@cache", "@slow"] },
    async ({ request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();
      const username = uniqueId("cache_user");

      const role = await apiCreateRole(request, token, {
        roleName: `缓存失效角色_${suffix}`,
        roleKey: `cache_${suffix}`,
        roleSort: 50,
        dataScope: 1,
      });
      createdRoleIds.push(role.roleId);

      const user = await apiCreateUser(request, token, {
        username,
        nickname: "缓存失效测试用户",
        password: PASSWORD,
        roleIds: [role.roleId],
      });
      createdUserIds.push(user.userId);

      const userToken = await apiLogin(request, username, PASSWORD);
      const denied = await request.get(`${E2E_API_URL}/sys-users`, {
        headers: authHeaders(userToken),
      });
      expect(denied.status()).toBe(403);

      const menuIds = await apiFindMenuIdsByPermissions(request, token, [
        "system:user:list",
      ]);
      await apiAssignRoleMenus(request, token, role.roleId, menuIds);

      // 同一个 access token，不重新登录也应立即获得权限
      const allowed = await request.get(`${E2E_API_URL}/sys-users`, {
        headers: authHeaders(userToken),
      });
      expect(allowed.status()).toBe(200);
    },
  );
});
