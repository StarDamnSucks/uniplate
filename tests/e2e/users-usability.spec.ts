import { test, expect } from "./fixtures/base";
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from "../shared/e2e-env";
import { loginAs } from "./helpers/auth";
import { waitForApiResponse } from "./helpers/common";

test.describe("用户管理易用性", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
    await page.goto("/system/users");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理", { timeout: 20_000 });
  });

  test("搜索框应同时支持用户名和昵称", { tag: ["@usability"] }, async ({ page }) => {
    await page.getByPlaceholder("搜索用户名/昵称...").fill("管理员");
    await waitForApiResponse(page, "/sys-users");
    await expect(page.getByRole("row", { name: /管理员/ })).toBeVisible();
  });

  test("搜索期间应显示加载反馈", { tag: ["@usability"] }, async ({ page }) => {
    await page.route("**/api/sys-users**", async (route) => {
      if (route.request().method() === "GET") {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
      }
      await route.continue();
    });

    const response = page.waitForResponse(
      (res) =>
        res.url().includes("/api/sys-users") &&
        res.request().method() === "GET",
    );
    await page.getByPlaceholder("搜索用户名/昵称...").fill("__no_match__");
    await expect(page.getByText("正在加载数据...")).toBeVisible();
    await response;
    await page.unroute("**/api/sys-users**");
  });

  test("375x667 下新建用户弹窗应完整可滚动", { tag: ["@usability"] }, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.getByRole("button", { name: "新建用户" }).click();
    const dialog = page.getByRole("dialog", { name: "新建用户" });
    await expect(dialog).toBeVisible();

    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(667);

    const scroll = await dialog.evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scroll.overflowY).toBe("auto");
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);

    await dialog.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByRole("button", { name: "保存" })).toBeVisible();
    await expect(page.getByRole("button", { name: "取消" })).toBeVisible();
  });

  test("390px 下表格与分页不应横向溢出", { tag: ["@usability"] }, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const container = page.locator('[data-slot="table-container"]');
    const widths = await container.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        left: rect.left,
        right: rect.right,
      };
    });
    // 容器本身不应溢出视口；超宽列通过容器内横向滚动查看
    expect(widths.left).toBeGreaterThanOrEqual(0);
    expect(widths.right).toBeLessThanOrEqual(390);
    expect(widths.scrollWidth).toBeGreaterThan(widths.clientWidth);

    const actionHeader = page.getByRole("columnheader", { name: "操作" });
    await container.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const headerBox = await actionHeader.boundingBox();
    expect(headerBox).not.toBeNull();
    expect(headerBox!.x).toBeGreaterThanOrEqual(0);
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(390);

    const summary = page.getByText(/第 \d+ \/ \d+ 页，共 \d+ 条/);
    const summaryBox = await summary.boundingBox();
    expect(summaryBox).not.toBeNull();
    expect(summaryBox!.height).toBeLessThan(40);
  });

  test("编辑时应能清空部门和邮箱并回显无部门", { tag: ["@usability"] }, async ({ page }) => {
    const username = `usability_ui_${Date.now()}`;
    const nickname = "易用性编辑测试";
    const login = await page.request.post("/api/auth/login", {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    });
    expect(login.status()).toBe(200);
    const token = (await login.json()).data.accessToken as string;
    const headers = { Authorization: `Bearer ${token}` };

    // 通过接口解析 seed 部门/角色 ID，避免写死主键
    const deptOptionsResp = await page.request.get("/api/sys-depts/options", {
      headers,
    });
    expect(deptOptionsResp.status()).toBe(200);
    const deptTree = (await deptOptionsResp.json()).data as Array<{
      deptId: string;
      deptName: string;
      children?: Array<{ deptId: string; deptName: string }>;
    }>;
    const findDept = (
      nodes: typeof deptTree,
    ): { deptId: string; deptName: string } | undefined => {
      for (const node of nodes) {
        if (node.deptName === "深圳总公司") return node;
        const child = node.children ? findDept(node.children) : undefined;
        if (child) return child;
      }
      return undefined;
    };
    const dept = findDept(deptTree);
    expect(dept, "未找到种子部门 深圳总公司").toBeTruthy();

    const roleOptionsResp = await page.request.get("/api/sys-roles/options", {
      headers,
    });
    expect(roleOptionsResp.status()).toBe(200);
    const roleOptions = (await roleOptionsResp.json()).data as Array<{
      roleId: string;
      roleName: string;
    }>;
    const role = roleOptions.find((item) => item.roleName === "普通角色");
    expect(role, "未找到种子角色 普通角色").toBeTruthy();

    const created = await page.request.post("/api/sys-users", {
      headers,
      data: {
        username,
        nickname,
        password: "ValidPass123",
        email: "clear-me@example.com",
        deptId: dept!.deptId,
        roleIds: [role!.roleId],
      },
    });
    expect(created.status()).toBe(201);
    const userId = (await created.json()).data.userId as string;

    try {
      const search = page.getByPlaceholder("搜索用户名/昵称...");
      await search.fill(username);
      await waitForApiResponse(page, "/sys-users");

      const row = page.getByRole("row", { name: new RegExp(username) });
      await row.getByRole("button", { name: "易用性编辑测试 的操作" }).click();
      await page.getByRole("menuitem", { name: "编辑用户" }).click();
      const dialog = page.getByRole("dialog", { name: "编辑用户" });
      await expect(dialog).toBeVisible();

      await dialog.getByRole("textbox", { name: "邮箱" }).fill("");
      await page.locator("#create-dept").click();
      await page.getByRole("option", { name: "无部门" }).click();
      await expect(page.locator("#create-dept")).toContainText("无部门");
      await page.getByRole("button", { name: "移除角色 普通角色" }).click();
      await page.getByRole("button", { name: "保存" }).click();
      await expect(page.getByText("用户更新成功")).toBeVisible();

      await expect
        .poll(async () => {
          const resp = await page.request.get(
            `/api/sys-users?pageNum=1&pageSize=10&keyword=${encodeURIComponent(username)}`,
            { headers },
          );
          if (resp.status() !== 200) return null;
          const body = await resp.json();
          return (
            body.data.rows.find(
              (item: { userId: string }) => String(item.userId) === userId,
            ) ?? null
          );
        })
        .toMatchObject({
          email: null,
          deptId: null,
          roleIds: [],
        });
    } finally {
      await page.request.delete(`/api/sys-users/${userId}`, { headers });
    }
  });

  test("用户页在 360/768/1024/1440 不横向溢出", { tag: ["@usability"] }, async ({ page }) => {
    for (const width of [360, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(200);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `${width}px 视口横向溢出`).toBeLessThanOrEqual(1);
    }
  });
});
