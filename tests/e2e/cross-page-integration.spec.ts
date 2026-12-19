import { test, expect } from "./fixtures/base";
import { loginAs, loginViaApi } from "./helpers/auth";
import {
  apiCreateUser,
  apiDeleteRole,
  apiDeleteUser,
  apiGetOperationLogDetail,
  apiListLoginLogs,
  apiListOperationLogs,
  apiListUsers,
  apiLogin,
} from "./helpers/api";
import {
  uniqueId,
  waitForApiResponse,
  submitAndExpectSuccess,
} from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

test.describe("跨页面集成测试", () => {
  test(
    "登录成功与失败都会写入登录日志",
    { tag: ["@integration", "@smoke"] },
    async ({ page, request }) => {
      const failedUsername = uniqueId("login_fail");
      const adminToken = await apiLogin(request);

      await test.step("先用 admin 登录系统（成功日志）", async () => {
        await loginAs(page);
      });

      await test.step("制造一次失败登录（失败日志）", async () => {
        const response = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username: failedUsername, password: "WrongPass123" },
        });
        expect(response.status()).toBe(401);
      });

      await test.step("API 校验成功/失败日志内容", async () => {
        const success = await apiListLoginLogs(request, adminToken, {
          username: "admin",
          status: 1,
        });
        expect(success.total).toBeGreaterThanOrEqual(1);
        expect(success.rows[0]?.["status"]).toBe(1);

        const failed = await apiListLoginLogs(request, adminToken, {
          username: failedUsername,
          status: 0,
        });
        expect(failed.total).toBe(1);
        // 失败原因统一为通用文案，避免登录日志成为账号枚举工具
        expect(failed.rows[0]?.["msg"]).toBe("用户名或密码错误");
      });

      await test.step("页面筛选失败登录日志并查看结果", async () => {
        await page.goto("/system/logs/login");
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("登录日志", { timeout: 20_000 });

        const searchResponse = waitForApiResponse(page, "/sys-logs/logins");
        await page.getByPlaceholder("搜索用户名").fill(failedUsername);
        await searchResponse;

        const rows = page.locator(
          '[data-slot="table-body"] [data-slot="table-row"]',
        );
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText(failedUsername);
        await expect(rows.first()).toContainText("失败");
      });
    },
  );
  test(
    "CRUD 操作后操作日志页面可见对应记录",
    { tag: ["@integration", "@slow"] },
    async ({ page, request }) => {
      const entityName = `集成测试_${Date.now()}`;
      const roleKey = `integration_role_${Date.now()}`;
      let accessToken = "";
      let roleId = "";

      try {
        await test.step("登录系统", async () => {
          await loginAs(page);
          accessToken = await loginViaApi(page);
        });

        await test.step("在角色管理创建一条记录", async () => {
          await page.goto("/system/roles");
          await expect(
            page.getByRole("main").locator('[data-slot="card-title"]'),
          ).toContainText("角色管理", { timeout: 20_000 });

          await page.getByRole("button", { name: "新建角色" }).click();
          await expect(page.getByRole("dialog")).toContainText("新建角色");

          await page.locator("#roleName").fill(entityName);
          await page.locator("#roleKey").fill(roleKey);

          await submitAndExpectSuccess(
            page,
            "保存",
            "/api/sys-roles",
            /保存成功|创建成功/,
          );
        });

        await test.step("查询新建角色 ID 以便清理", async () => {
          const response = await page.request.get(
            `/api/sys-roles?pageNum=1&pageSize=100&roleName=${encodeURIComponent(entityName)}`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
          );
          expect(response.ok()).toBeTruthy();
          const body = await response.json();
          roleId = String(body?.data?.rows?.[0]?.roleId ?? "");
          expect(roleId).not.toBe("");
        });

        await test.step("确认操作日志已写入数据库", async () => {
          // 拦截器是 fire-and-forget 写入，轮询等待本次操作的日志落库。
          // 注意：列表摘要不包含 operationParam，实体名称只存在于详情中，
          // 因此按标题筛出候选日志后逐条查询详情精确匹配实体名称。
          await expect
            .poll(
              async () => {
                const response = await page.request.get(
                  `/api/sys-logs/operations?pageNum=1&pageSize=20&title=${encodeURIComponent("角色管理")}`,
                  { headers: { Authorization: `Bearer ${accessToken}` } },
                );
                if (!response.ok()) return false;

                const body = await response.json();
                const rows: Array<{ operationId?: string }> =
                  body?.data?.rows ?? [];

                // 只检查最近 10 条，避免逐条请求详情放大 E2E 时长
                for (const row of rows.slice(0, 10)) {
                  if (!row.operationId) continue;

                  const detailResponse = await page.request.get(
                    `/api/sys-logs/operations/${row.operationId}`,
                    { headers: { Authorization: `Bearer ${accessToken}` } },
                  );
                  if (!detailResponse.ok()) continue;

                  const detail = await detailResponse.json();
                  if (
                    String(detail?.data?.operationParam ?? "").includes(
                      entityName,
                    )
                  ) {
                    return true;
                  }
                }

                return false;
              },
              { timeout: 20_000, message: "操作日志未写入数据库" },
            )
            .toBe(true);
        });

        await test.step("导航到操作日志页面查看是否有新记录", async () => {
          await page.goto("/system/logs/operation", {
            waitUntil: "domcontentloaded",
          });
          await expect(
            page.getByRole("main").locator('[data-slot="card-title"]'),
          ).toContainText("操作日志", { timeout: 15_000 });

          // title 查询参数对应数据库的 requestModule 字段
          const searchResponse = waitForApiResponse(
            page,
            "/sys-logs/operations",
            15_000,
          );
          await page.getByPlaceholder("搜索标题").fill("角色管理");
          await searchResponse;

          // 轮询等待表格渲染出「角色管理 + 新增」的日志行
          await expect(async () => {
            const rows = page.locator(
              '[data-slot="table-body"] [data-slot="table-row"]',
            );
            const rowTexts = await rows.allTextContents();
            expect(
              rowTexts.some(
                (text) => text.includes("角色管理") && text.includes("新增"),
              ),
            ).toBe(true);
          }).toPass({ timeout: 20_000 });
        });
      } finally {
        if (roleId) {
          await apiDeleteRole(request, accessToken, roleId);
        }
      }
    },
  );

  test(
    "创建用户后操作日志精确匹配目标用户",
    { tag: ["@integration", "@slow"] },
    async ({ page, request }) => {
      const username = uniqueId("int_user");
      const adminToken = await apiLogin(request);
      const user = await apiCreateUser(request, adminToken, {
        username,
        nickname: "集成测试用户",
        password: "Str0ngPass123",
      });

      try {
        await test.step("轮询操作日志详情，精确匹配目标用户名", async () => {
          await expect
            .poll(
              async () => {
                const logs = await apiListOperationLogs(request, adminToken, {
                  title: "用户管理",
                  pageSize: 50,
                });
                for (const row of logs.rows.slice(0, 20)) {
                  const detail = await apiGetOperationLogDetail(
                    request,
                    adminToken,
                    row.operationId,
                  );
                  const operationParam =
                    typeof detail["operationParam"] === "string"
                      ? detail["operationParam"]
                      : "";
                  if (operationParam.includes(username)) {
                    return true;
                  }
                }
                return false;
              },
              { timeout: 20_000, message: "未找到包含目标用户名的操作日志" },
            )
            .toBe(true);
        });

        await test.step("页面按模块筛选后能看到新增日志", async () => {
          // 放在 API 登录之后，避免 request 上下文的登录覆盖页面 refreshTokenHash
          await loginAs(page);
          await page.goto("/system/logs/operation");
          await expect(
            page.getByRole("main").locator('[data-slot="card-title"]'),
          ).toContainText("操作日志", { timeout: 20_000 });

          const searchResponse = waitForApiResponse(
            page,
            "/sys-logs/operations",
          );
          await page.getByPlaceholder("搜索标题").fill("用户管理");
          await searchResponse;

          const rows = page.locator(
            '[data-slot="table-body"] [data-slot="table-row"]',
          );
          await expect(async () => {
            const rowTexts = await rows.allTextContents();
            expect(
              rowTexts.some(
                (text) => text.includes("用户管理") && text.includes("新增"),
              ),
            ).toBe(true);
          }).toPass({ timeout: 20_000 });
        });
      } finally {
        await apiDeleteUser(request, adminToken, user.userId);
      }
    },
  );
  test(
    "创建用户 → 登录新用户 → 验证侧边栏导航正常",
    { tag: ["@integration", "@slow"] },
    async ({ page }) => {
      const username = uniqueId("flow");
      const password = "Str0ngPass123";

      await test.step("管理员登录并创建新用户", async () => {
        await loginAs(page);
        await page.goto("/system/users");
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("用户管理", { timeout: 20_000 });

        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill("集成流程测试用户");
        await page.locator("#create-password").fill(password);

        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-users",
          "用户创建成功",
        );
      });

      await test.step("退出当前账号", async () => {
        // 通过清除认证状态模拟登出
        await page.context().clearCookies();
        await page.goto("/auth/login");
        await page.waitForURL(/\/auth\/login/);
        await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
      });

      await test.step("用新用户登录并验证仪表盘可访问", async () => {
        await page.fill("#login-username", username);
        await page.fill("#login-password", password);
        await page.getByRole("button", { name: "登录" }).click();

        // 等待跳转仪表盘
        await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
        await expect(page).toHaveURL(/\/dashboard/);
        // 验证侧边栏渲染完成；未分配任何角色时不应出现系统菜单
        await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({
          timeout: 20_000,
        });
        await expect(page.getByRole("link", { name: "用户管理" })).toHaveCount(
          0,
        );
      });
    },
  );

  test(
    "创建部门 → 创建用户归属该部门 → 验证用户可登录",
    { tag: ["@integration", "@slow"] },
    async ({ page, request }) => {
      const deptName = `E2E集成部门_${Date.now()}`;
      const username = uniqueId("dept_user");

      await test.step("管理员登录", async () => {
        await loginAs(page);
      });

      await test.step("创建一个新部门", async () => {
        await page.goto("/system/depts");
        await expect(
          page.locator('[data-slot="card-title"]', { hasText: "部门管理" }),
        ).toBeVisible({ timeout: 20_000 });

        // 通过顶部的"新建部门"按钮创建
        await page.getByRole("button", { name: /新建部门/ }).click();
        await expect(page.getByRole("dialog")).toContainText("新建部门");

        // 填写部门信息
        await page.locator("#deptName").fill(deptName);
        await page.locator("#orderNum").fill("99");
        await page.locator("#leader").fill("集成测试负责人");
        await page.locator("#phone").fill("13800138000");
        await page.locator("#email").fill("dept_e2e@test.com");

        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-depts",
          /保存成功|创建成功/,
        );
      });

      await test.step("创建一个新用户并归属该部门", async () => {
        await page.goto("/system/users");
        await expect(
          page.getByRole("main").locator('[data-slot="card-title"]'),
        ).toContainText("用户管理", { timeout: 20_000 });

        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill("部门归属测试用户");
        await page.locator("#create-password").fill("Str0ngPass123");

        // 选择部门
        await page.locator("#create-dept").click();
        await page.getByRole("option", { name: deptName }).click();

        await submitAndExpectSuccess(
          page,
          "保存",
          "/api/sys-users",
          "用户创建成功",
        );

        // 独立 oracle：用户必须真的挂到新建部门上
        const adminToken = await apiLogin(request);
        const created = await apiListUsers(request, adminToken, {
          username,
        });
        expect(created.total).toBe(1);
        expect(created.rows[0]?.deptName).toBe(deptName);
      });

      await test.step("退出并用新用户登录验证", async () => {
        // 清除 cookie 登出
        await page.context().clearCookies();
        await page.goto("/auth/login");
        await page.waitForURL(/\/auth\/login/);

        await page.fill("#login-username", username);
        await page.fill("#login-password", "Str0ngPass123");
        await page.getByRole("button", { name: "登录" }).click();

        await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
        await expect(page).toHaveURL(/\/dashboard/);
      });
    },
  );
});
