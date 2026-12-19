import { test, expect } from "./fixtures/base";
import { loginAs, loginViaApi } from "./helpers/auth";
import { uniqueId, waitForApiResponse } from "./helpers/common";

test.describe("边界与异常场景", () => {
  /** 本文件创建的用户名，测试结束后统一清理，避免污染后续精确计数用例 */
  const createdUsernames: string[] = [];

  test.beforeEach(async ({ page }) => {
    await loginAs(page);
  });

  test.afterEach(async ({ page }) => {
    const usernames = createdUsernames.splice(0);
    if (usernames.length === 0) return;
    try {
      const token = await loginViaApi(page);
      const headers = { Authorization: `Bearer ${token}` };
      for (const username of usernames) {
        const response = await page.request.get(
          `/api/sys-users?keyword=${encodeURIComponent(username)}&pageNum=1&pageSize=50`,
          { headers },
        );
        if (!response.ok()) continue;
        const body = await response.json();
        const rows = (body?.data?.rows ?? body?.rows ?? []) as Array<{
          userId: string;
          username: string;
        }>;
        for (const row of rows) {
          if (row.username !== username) continue;
          await page.request.delete(`/api/sys-users/${row.userId}`, {
            headers,
          });
        }
      }
    } catch (error) {
      test.info().errors.push({
        message: `清理边界用例创建的用户失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  });

  test("不存在的页面显示 404", { tag: ["@edge"] }, async ({ page }) => {
    await test.step("访问一个不存在的路由", async () => {
      await page.goto("/nonexistent/page");
      // 等待 404 页面加载
      await expect(page.getByText("404")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("页面未找到")).toBeVisible();
    });

    await test.step("通过 API 访问不存在的资源", async () => {
      const resp = await page.request.get("/api/sys-users/999999999999");
      expect(resp.status()).toBe(404);
    });
  });

  test("列表为空时的空状态展示", { tag: ["@edge"] }, async ({ page }) => {
    await test.step("访问一个页面并尝试使用不可能匹配的搜索词", async () => {
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      // 使用一个极低概率匹配的搜索词；先注册监听，等待带该关键字的具体响应
      const keyword = "__THIS_USER_SHOULD_NOT_EXIST_99999__";
      const searchResponse = page.waitForResponse(
        (resp) => {
          const url = new URL(resp.url());
          return (
            url.pathname.endsWith("/sys-users") &&
            url.searchParams.get("keyword") === keyword
          );
        },
        { timeout: 20_000 },
      );

      await page.getByPlaceholder("搜索用户名/昵称...").fill(keyword);
      await searchResponse;

      // 验证表格显示空状态
      await expect(
        page
          .locator('[data-slot="table-body"]')
          .getByText("未找到匹配用户，试试清空筛选"),
      ).toBeVisible({ timeout: 20_000 });
    });
  });

  test("超长文本保存应有反馈", { tag: ["@edge"] }, async ({ page }) => {
    await test.step("打开新建角色对话框", async () => {
      await page.goto("/system/roles");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("角色管理", { timeout: 20_000 });

      await page.getByRole("button", { name: "新建角色" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建角色");
    });

    await test.step("输入超长文本", async () => {
      const longText = "A".repeat(500);

      await page.locator("#roleName").fill(longText);
      await page.locator("#roleKey").fill(`long_text_${Date.now()}`);
      await page.locator("#remark").fill(longText);

      // 尝试保存
      await page.getByRole("button", { name: "保存" }).click();

      // 必须命中具体长度校验文案；任意 toast 可能掩盖其他错误
      await expect(page.getByText("角色名称不能超过32个字符")).toBeVisible({
        timeout: 8_000,
      });
    });

    // 关闭对话框
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /取消/i })
      .click()
      .catch(() => {});
  });

  test("XSS 尝试 - 输入脚本标签", { tag: ["@edge"] }, async ({ page }) => {
    const xssPayload = "<script>alert('XSS')</script>";
    const username = `xss_test_${Date.now()}`;
    createdUsernames.push(username);

    // 监听原生 alert：脚本一旦执行，Playwright 会收到 dialog 事件，
    // 这里既阻断弹窗（否则会永久阻塞后续断言），也把事实记下来。
    let alertTriggered = false;
    page.on("dialog", async (dialog) => {
      alertTriggered = true;
      await dialog.dismiss();
    });

    await test.step("在搜索框输入 XSS 脚本", async () => {
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      const searchInput = page.getByPlaceholder("搜索用户名/昵称...");
      await searchInput.fill(xssPayload);

      // 验证输入内容被安全转义显示（脚本不会执行）
      const inputValue = await searchInput.inputValue();
      // 输入框应保留原始输入（React 受控组件），但不会触发脚本执行
      expect(inputValue).toContain("<script>");
    });

    await test.step("尝试在新建用户表单中输入 XSS", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");

      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill(xssPayload);
      await page.locator("#create-password").fill("Str0ngPass123");

      await page.getByRole("button", { name: "保存" }).click();

      // 断言确定的成功文案，而不是「出现任意提示」：
      // 服务端当前接受 <script> 作为昵称（仅校验长度与空白），
      // 因此走到成功路径是确定行为。若后端将来禁止尖括号，
      // 这条会变红，那正是需要同步更新用例的信号。
      await expect(
        page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
      ).toBeVisible({ timeout: 20_000 });
    });

    // 创建成功后列表刷新，昵称列必须原样渲染为文本而不是被当作 HTML
    await expect(
      page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: username }),
    ).toContainText("<script>");
    // 全程不应触发任何脚本：alert 未被调用
    expect(alertTriggered).toBe(false);
  });

  // 故障演练：用例故意让列表请求连接被拒，允许出现运行时诊断
  test.describe("网络故障演练", () => {
    test.use({ allowRuntimeDiagnostics: true });

    test("网络错误时的错误提示", { tag: ["@edge"] }, async ({ page }) => {
      await test.step("模拟离线状态后访问页面", async () => {
        // 使用 Playwright 的 page.route 拦截 API 请求返回错误
        await page.route("**/sys-users**", async (route) => {
          await route.abort("connectionrefused");
        });

        // 导航到需要网络请求的页面
        await page.goto("/system/users");

        // 断言具体文案，而不是「任意包含失败/错误/请重试的文本」：
        // 后者会被骨架屏提示、无关告警或其它模块的错误覆盖，
        // 真正的「列表请求失败」回归反而可能漏掉。
        // 表格错误态渲染 <p role="alert">{error}</p>，文案来自 usePaginatedList 的 errorMessage。
        await expect(
          page.getByRole("alert").filter({ hasText: "获取用户列表失败" }),
        ).toBeVisible({ timeout: 20_000 });
        // 同时确认错误不只是一个 toast：表格主体必须处于错误态（旧数据被覆盖）
        await expect(page.getByRole("button", { name: "重试" })).toBeVisible();

        // 清理 route 拦截
        await page.unroute("**/sys-users**");
      });
    });
  });

  test("并发操作冲突提示", { tag: ["@edge"] }, async ({ page }) => {
    const username = `concurrent_${Date.now()}`;
    createdUsernames.push(username);

    await test.step("快速连续两次提交创建用户", async () => {
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");

      // 填写相同信息（用户名唯一性冲突）
      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill("并发测试用户");
      await page.locator("#create-password").fill("Str0ngPass123");

      // 第一次保存
      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
      ).toBeVisible({ timeout: 20_000 });

      // 再次打开对话框并提交相同用户名，期望冲突提示
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");

      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill("并发测试用户_重复");
      await page.locator("#create-password").fill("Str0ngPass123");

      await page.getByRole("button", { name: "保存" }).click();

      // 期望出现错误提示
      await expect(
        page.getByRole("listitem").filter({ hasText: /失败|已存在|重复/ }),
      ).toBeVisible({ timeout: 20_000 });
    });
  });

  test("快速双击保存按钮防重复", { tag: ["@edge"] }, async ({ page }) => {
    const username = `doubleclick_${Date.now()}`;
    createdUsernames.push(username);

    await test.step("打开新建用户对话框", async () => {
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");
    });

    await test.step("填写表单并快速双击保存按钮", async () => {
      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill("双击测试用户");
      await page.locator("#create-password").fill("Str0ngPass123");

      const saveBtn = page.getByRole("button", { name: "保存" });
      const createResponse = page.waitForResponse(
        (resp) =>
          resp.request().method() === "POST" &&
          new URL(resp.url()).pathname.endsWith("/sys-users"),
        { timeout: 20_000 },
      );

      // 快速双击（使用 delay 模拟真实快速点击）
      await saveBtn.click();
      await saveBtn.click({ delay: 50, timeout: 1_000 }).catch(() => {});
      await createResponse;

      // 应该只创建一条成功记录（系统应防重），由下方行数断言验证
    });

    // 验证只创建了一个用户
    await test.step("验证没有重复创建", async () => {
      await page.reload();

      const searchResponse = page.waitForResponse(
        (resp) => {
          const url = new URL(resp.url());
          return (
            url.pathname.endsWith("/sys-users") &&
            url.searchParams.get("keyword") === username
          );
        },
        { timeout: 20_000 },
      );
      await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
      await searchResponse;

      const rows = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: username });
      const rowCount = await rows.count();
      expect(rowCount).toBeLessThanOrEqual(1);
    });
  });

  test("会话过期后操作重定向登录页", { tag: ["@edge"] }, async ({ page }) => {
    await test.step("先登录系统并导航到一个页面", async () => {
      await loginAs(page);
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });
    });

    await test.step("拦截 API 请求返回 401 模拟 token 过期", async () => {
      // 使用 page.route 拦截所有 /api/ 请求返回 401
      // 比 clearCookies() + 点击刷新更稳定，确保前端 auth 拦截器能可靠捕获
      await page.route("**/api/**", async (route) => {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({
            code: 401,
            message: "token 已过期",
            data: null,
          }),
        });
      });
    });

    await test.step("触发 API 调用并等待重定向", async () => {
      await page.getByRole("button", { name: /刷新/ }).click();

      // 使用 toPass 轮询模式等待重定向到登录页
      await expect(async () => {
        const currentUrl = page.url();
        expect(currentUrl).toContain("/auth/login");
      }).toPass({ timeout: 20_000 });
    });

    await test.step("清理路由拦截", async () => {
      await page.unroute("**/api/**");
    });
  });

  test("SQL 注入尝试", { tag: ["@edge"] }, async ({ page }) => {
    const sqlInjectionPayloads = [
      "admin' OR '1'='1",
      "admin' --",
      "'; DROP TABLE sys_user; --",
      'admin" OR "1"="1',
    ];

    await test.step("在登录页面尝试 SQL 注入", async () => {
      // beforeEach 已登录；已登录访问 /auth/login 会跳首页，先清会话再测登录页
      await page.context().clearCookies();
      await page.goto("/auth/login");
      await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();

      for (const payload of sqlInjectionPayloads) {
        await page.fill("#login-username", payload);
        await page.fill("#login-password", "Str0ngPass123");
        await page.getByRole("button", { name: "登录" }).click();

        // 使用 toPass 轮询确认仍停留在登录页（非等待固定时间）
        await expect(async () => {
          expect(page.url()).toContain("/auth/login");
        }).toPass({ timeout: 20_000 });
      }
    });

    await test.step("在搜索框尝试 SQL 注入", async () => {
      await loginAs(page);
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      const searchInput = page.getByPlaceholder("搜索用户名/昵称...");
      await searchInput.fill("admin' OR '1'='1");
      await waitForApiResponse(page, "/sys-users");

      // 页面应当正常加载（没有崩溃或报错）
      await expect(page.locator('[data-slot="table"]')).toBeVisible({
        timeout: 5_000,
      });

      // 验证 SQL 注入没有返回所有用户（搜索应返回空或少量结果）
      await expect(page.getByText("未找到匹配用户")).toBeVisible();
    });
  });

  test("Unicode 规范化尝试", { tag: ["@edge"] }, async ({ page }) => {
    await test.step("使用全角字符尝试登录", async () => {
      // beforeEach 已登录；已登录访问 /auth/login 会跳首页，先清会话再测登录页
      await page.context().clearCookies();
      await page.goto("/auth/login");
      await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();

      // 全角字符 "ａｄｍｉｎ"（U+FF41 等）
      await page.fill("#login-username", "\uFF41\uFF44\uFF4D\uFF49\uFF4E");
      await page.fill("#login-password", "Str0ngPass123");
      await page.getByRole("button", { name: "登录" }).click();

      // 全角用户名不应绕过认证：仍停留在登录页，并出现「用户名或密码错误」。
      // 不断言「任意 toast」——那样登录接口 500 或 CSRF 失败也会让用例变绿。
      expect(page.url()).toContain("/auth/login");
      await expect(
        page.getByRole("listitem").filter({ hasText: "用户名或密码错误" }),
      ).toBeVisible({ timeout: 20_000 });
    });

    await test.step("创建含特殊 Unicode 字符的用户", async () => {
      await loginAs(page);
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");

      // 使用 emoji 和特殊符号作为昵称
      const unicodeUsername = uniqueId("unicode");
      await page.locator("#create-username").fill(unicodeUsername);
      await page.locator("#create-nickname").fill("用户🔥测试🌟💯");
      await page.locator("#create-password").fill("Str0ngPass123");

      await page.getByRole("button", { name: "保存" }).click();

      // 特殊字符应原样保存，创建成功
      await expect(
        page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
      ).toBeVisible({ timeout: 20_000 });
    });
  });
});
