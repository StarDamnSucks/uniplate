import { test, expect } from "./fixtures/auth";
import { uniqueId, waitForApiResponse, openRowActions } from "./helpers/common";
import { E2E_API_URL } from "../shared/e2e-env";

test.describe("用户管理 - 高级操作", () => {
  /** 跟踪本 describe 中创建的用户名，用于 afterEach 自动清理 */
  const createdUsernames: string[] = [];
  test.beforeEach(async ({ page }) => {
    await page.goto("/system/users");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("用户管理", { timeout: 20_000 });
  });

  /** 自动清理本测试中创建的用户（即使测试失败也会执行） */
  test.afterEach(async ({ page }) => {
    const usernames = createdUsernames.splice(0);
    if (usernames.length === 0) return;

    try {
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 20_000 });

      for (const username of usernames) {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;

        const row = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: username });
        if ((await row.count()) > 0) {
          await openRowActions(page, username, "删除用户");
          await page.getByRole("button", { name: "确认删除" }).click();
          await expect(
            page.getByRole("listitem").filter({ hasText: /删除成功/ }),
          ).toBeVisible({ timeout: 20_000 });
        }
      }
    } catch (error) {
      // 清理失败必须进入测试错误列表：直接吞掉会让残留数据污染后续精确计数用例
      test.info().errors.push({
        message: `清理测试用户失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
        ...(error instanceof Error && error.stack !== undefined
          ? { stack: error.stack }
          : {}),
      });
    }
  });

  test(
    "新建用户表单必填校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建用户对话框", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
      });

      await test.step("不填必填字段直接点击保存", async () => {
        await page.getByRole("button", { name: "保存" }).click();
      });

      await test.step("验证用户名必填提示", async () => {
        await expect(page.locator("#create-username")).toHaveAttribute(
          "aria-invalid",
          "true",
        );
        // 检查错误提示文本
        await expect(
          page.getByRole("alert").filter({ hasText: "请输入用户名" }),
        ).toBeVisible();
      });

      await test.step("验证昵称必填提示", async () => {
        await expect(
          page.getByRole("alert").filter({ hasText: "请输入昵称" }),
        ).toBeVisible();
      });

      await test.step("验证密码必填提示", async () => {
        await expect(
          page.getByRole("alert").filter({ hasText: "请输入密码" }),
        ).toBeVisible();
      });

      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    },
  );

  test(
    "新建用户密码强度校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建用户对话框", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
      });

      await test.step("填写用户名和昵称", async () => {
        await page
          .locator("#create-username")
          .fill(`strength_test_${Date.now()}`);
        await page.locator("#create-nickname").fill("密码强度测试");
      });

      await test.step("输入过短的密码（5字符）", async () => {
        await page.locator("#create-password").fill("12345");
      });

      await test.step("点击保存", async () => {
        await page.getByRole("button", { name: "保存" }).click();
      });

      await test.step("验证密码长度校验提示", async () => {
        await expect(
          page.getByRole("alert").filter({ hasText: "至少8个字符" }),
        ).toBeVisible();
      });

      await test.step("仅字母密码应提示包含数字", async () => {
        await page.locator("#create-password").fill("abcdefgh");
        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page.getByRole("alert").filter({ hasText: "必须包含数字" }),
        ).toBeVisible();
      });

      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    },
  );

  test(
    "用户状态切换（启用/停用）",
    { tag: ["@crud"] },
    async ({ page, request }) => {
      // 创建测试用户，然后编辑切换状态
      const username = uniqueId("e2e_user");
      const nickname = "状态测试用户";

      await test.step("创建一个新用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户创建成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
        createdUsernames.push(username);
      });

      await test.step("搜索新建的用户", async () => {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;
      });

      await test.step("编辑用户切换状态为停用", async () => {
        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");

        // 切换状态为停用
        await page.locator("#create-status").click();
        await page.getByRole("option", { name: "停用" }).click();

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户更新成功|更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 独立 oracle：停用后该账号不能再登录
        const login = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: "Str0ngPass123" },
        });
        expect(login.status()).toBe(401);
      });
    },
  );

  test(
    "重置用户密码后新密码可登录、旧密码失效",
    { tag: ["@crud"] },
    async ({ page, request }) => {
      // 创建一个测试用户然后重置密码
      const username = uniqueId("reset_pwd");
      const nickname = "重置密码测试";

      await test.step("先创建测试用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户创建成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });
      createdUsernames.push(username);
      await test.step("搜索并编辑该用户", async () => {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;

        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");
      });

      await test.step("输入新密码并保存", async () => {
        // 编辑模式下密码字段显示"留空不修改"，填入新密码即重置
        await page.locator("#create-password").fill("newPassword456");
        // 修改昵称以确认表单提交
        await page.locator("#create-nickname").clear();
        await page.locator("#create-nickname").fill(`${nickname}_updated`);

        await page.getByRole("button", { name: "保存" }).click();

        // L46: 编辑态填写密码等于重置密码，需先确认强制下线影响
        const resetConfirm = page.getByRole("alertdialog");
        await expect(resetConfirm).toContainText("确认重置密码", {
          timeout: 10_000,
        });
        await resetConfirm
          .getByRole("button", { name: "确认重置并保存" })
          .click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户信息已更新|密码已重置|更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });

        // 独立 oracle：新密码可登录、旧密码失效
        const newLogin = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: "newPassword456" },
        });
        expect(newLogin.status()).toBe(200);
        const newLoginBody = await newLogin.json();
        expect(newLoginBody.data.mustChangePassword).toBe(true);

        const oldLogin = await request.post(`${E2E_API_URL}/auth/login`, {
          data: { username, password: "Str0ngPass123" },
        });
        expect(oldLogin.status()).toBe(401);
      });
    },
  );

  test(
    "批量删除用户 - 选择多条后删除按钮可见",
    { tag: ["@crud"] },
    async ({ page }) => {
      const username = uniqueId("batch_select_user");

      await test.step("验证表格中有多选框", async () => {
        const selectAllCheckbox = page.getByRole("checkbox", {
          name: "全选本页用户",
        });
        await expect(selectAllCheckbox).toBeVisible();
      });

      await test.step("创建并搜索测试用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill("批量选择测试用户");
        await page.locator("#create-password").fill("Str0ngPass123");
        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
        ).toBeVisible({ timeout: 20_000 });
        createdUsernames.push(username);

        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;
      });

      await test.step("勾选一行后查看批量删除按钮", async () => {
        const rowCheckbox = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: username })
          .getByRole("checkbox");
        await rowCheckbox.check();

        await expect(page.getByText("已选 1 条")).toBeVisible();
        await expect(
          page.getByRole("button", { name: "批量删除" }),
        ).toBeVisible();
      });

      await test.step("取消选择", async () => {
        const rowCheckbox = page
          .locator('[data-slot="table-body"] [data-slot="table-row"]')
          .filter({ hasText: username })
          .getByRole("checkbox");
        await rowCheckbox.uncheck();
        await expect(page.getByText(/已选/)).not.toBeVisible();
      });
    },
  );

  test("快捷启用/停用账户", { tag: ["@crud"] }, async ({ page }) => {
    const username = uniqueId("toggle_user");
    const nickname = "快捷状态测试用户";

    await test.step("创建测试用户", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");
      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill(nickname);
      await page.locator("#create-password").fill("Str0ngPass123");
      await page.getByRole("button", { name: "保存" }).click();
      await expect(
        page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
      ).toBeVisible({ timeout: 20_000 });
      createdUsernames.push(username);
    });

    await test.step("搜索并停用账户", async () => {
      const searchResponse = waitForApiResponse(page, "/sys-users");
      await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
      await searchResponse;

      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: username });
      await expect(row.getByText("正常", { exact: true })).toBeVisible();

      await row.getByRole("button", { name: `停用账户 ${username}` }).click();
      const confirm = page.getByRole("alertdialog", { name: "停用账户" });
      await expect(confirm).toBeVisible();
      const refreshResponse = waitForApiResponse(page, "/sys-users");
      await confirm.getByRole("button", { name: "确认停用" }).click();
      await refreshResponse;

      await expect(
        page.getByRole("listitem").filter({ hasText: "账户已停用" }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(row.getByText("停用", { exact: true })).toBeVisible();
    });

    await test.step("重新启用账户", async () => {
      const row = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .filter({ hasText: username });
      const refreshResponse = waitForApiResponse(page, "/sys-users");
      await row.getByRole("button", { name: `启用账户 ${username}` }).click();
      await refreshResponse;

      await expect(
        page.getByRole("listitem").filter({ hasText: "账户已启用" }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(row.getByText("正常", { exact: true })).toBeVisible();
    });
  });

  test(
    "批量启用/停用/删除用户",
    { tag: ["@crud", "@slow"] },
    async ({ page }) => {
      const prefix = uniqueId("batch_user");
      const usernames = [`${prefix}_a`, `${prefix}_b`] as const;

      await test.step("创建两个测试用户", async () => {
        for (const [i, username] of usernames.entries()) {
          await page.getByRole("button", { name: "新建用户" }).click();
          await expect(page.getByRole("dialog")).toContainText("新建用户");
          await page.locator("#create-username").fill(username);
          await page.locator("#create-nickname").fill(`${prefix}_${i}`);
          await page.locator("#create-password").fill("Str0ngPass123");
          await page.getByRole("button", { name: "保存" }).click();
          await expect(
            page.getByRole("listitem").filter({ hasText: "用户创建成功" }),
          ).toBeVisible({ timeout: 20_000 });
          createdUsernames.push(username);
        }
      });

      await test.step("搜索并勾选两个用户", async () => {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(prefix);
        await searchResponse;

        for (const username of usernames) {
          await page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username })
            .getByRole("checkbox")
            .check();
        }
        await expect(page.getByText("已选 2 条")).toBeVisible();
      });

      await test.step("批量停用", async () => {
        await page.getByRole("button", { name: "批量停用" }).click();
        const confirm = page.getByRole("alertdialog", { name: "批量停用用户" });
        await expect(confirm).toBeVisible();
        await confirm.getByRole("button", { name: "确认停用" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "已停用 2 个账户" }),
        ).toBeVisible({ timeout: 20_000 });

        for (const username of usernames) {
          const row = page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username });
          await expect(row.getByText("停用", { exact: true })).toBeVisible();
        }
      });

      await test.step("批量重新启用", async () => {
        for (const username of usernames) {
          await page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username })
            .getByRole("checkbox")
            .check();
        }
        await page.getByRole("button", { name: "批量启用" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "已启用 2 个账户" }),
        ).toBeVisible({ timeout: 20_000 });

        for (const username of usernames) {
          const row = page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username });
          await expect(row.getByText("正常", { exact: true })).toBeVisible();
        }
      });

      await test.step("批量删除", async () => {
        for (const username of usernames) {
          await page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username })
            .getByRole("checkbox")
            .check();
        }
        await page.getByRole("button", { name: "批量删除" }).click();
        await expect(page.getByText("批量删除用户")).toBeVisible();
        await page.getByRole("button", { name: "确认删除" }).click();
        await expect(
          page.getByRole("listitem").filter({ hasText: "已删除 2 个用户" }),
        ).toBeVisible({ timeout: 20_000 });

        for (const username of usernames) {
          await expect(
            page
              .locator('[data-slot="table-body"] [data-slot="table-row"]')
              .filter({ hasText: username }),
          ).toHaveCount(0);
        }
      });
    },
  );

  test(
    "编辑用户（修改昵称、邮箱、手机号）",
    { tag: ["@crud"] },
    async ({ page }) => {
      const username = uniqueId("edit_user");
      const nickname = "待编辑用户";

      await test.step("先创建测试用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户创建成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });

      createdUsernames.push(username);

      await test.step("搜索并编辑用户", async () => {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;

        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");
      });

      await test.step("修改昵称、邮箱、手机号并保存", async () => {
        await page.locator("#create-nickname").clear();
        await page.locator("#create-nickname").fill(`${nickname}_edited`);

        await page.locator("#create-email").clear();
        await page.locator("#create-email").fill("edited@e2e.test.com");

        await page.locator("#create-phone").clear();
        await page.locator("#create-phone").fill("13900139000");

        await page.getByRole("button", { name: "保存" }).click();

        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户更新成功|更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });
    },
  );

  test("分配角色弹窗交互", { tag: ["@crud"] }, async ({ page }) => {
    const username = uniqueId("role_user");
    const nickname = "角色分配测试";

    await test.step("打开新建用户对话框", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");
    });

    await test.step("填写基本信息", async () => {
      await page.locator("#create-username").fill(username);
      await page.locator("#create-nickname").fill(nickname);
      await page.locator("#create-password").fill("Str0ngPass123");
    });

    await test.step("打开角色分配弹窗", async () => {
      // 点击角色选择器的触发按钮
      const roleTrigger = page.getByRole("combobox", {
        name: /角色|请选择角色/,
      });
      await roleTrigger.click();

      // 等待 Popover 内容出现
      await expect(
        page.locator('[role="dialog"] [role="listbox"]'),
      ).toBeVisible({ timeout: 5_000 });
    });

    await test.step("在角色搜索框输入关键词", async () => {
      const searchInput = page.getByPlaceholder("搜索角色...");
      await expect(searchInput).toBeVisible();
      await searchInput.fill("超级");
    });

    await test.step("选择一个角色", async () => {
      const roleOption = page.locator('[role="option"]').first();
      await expect(roleOption).toBeVisible();
      const roleName = (await roleOption.innerText()).trim();
      await roleOption.click();
      await expect(page.getByText(roleName).first()).toBeVisible({
        timeout: 3_000,
      });

      // 关闭角色 Popover，避免其遮挡底部按钮
      await page.keyboard.press("Escape");
    });

    // 关闭对话框
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /取消/i })
      .click();
  });

  test(
    "新建用户邮箱格式校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建用户对话框", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
      });

      await test.step("填写基本信息并输入错误格式邮箱", async () => {
        const username = uniqueId("email_test");
        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill("邮箱校验测试");
        await page.locator("#create-password").fill("Str0ngPass123");
        await page.locator("#create-email").fill("invalid-email");

        await page.getByRole("button", { name: "保存" }).click();

        // 验证邮箱格式错误提示
        await expect(page.getByText("邮箱格式不正确")).toBeVisible({
          timeout: 5_000,
        });
      });

      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    },
  );

  test(
    "新建用户手机号长度校验",
    { tag: ["@crud", "@validation"] },
    async ({ page }) => {
      await test.step("打开新建用户对话框", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
      });

      await test.step("填写基本信息并输入超长手机号", async () => {
        const username = uniqueId("phone_test");
        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill("手机校验测试");
        await page.locator("#create-password").fill("Str0ngPass123");
        // 后端仅限制 18 字符，前端与之对齐；不再强制大陆手机号格式
        await page.locator("#create-phone").fill("1".repeat(19));

        await page.getByRole("button", { name: "保存" }).click();

        await expect(page.getByText("手机号不能超过18个字符")).toBeVisible({
          timeout: 5_000,
        });
      });

      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    },
  );

  test("取消按钮关闭弹窗并重置表单", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("打开新建用户对话框并填写信息", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");
      await page.locator("#create-username").fill("cancel_test_user");
      await page.locator("#create-nickname").fill("取消测试");
    });

    await test.step("点击取消按钮关闭弹窗", async () => {
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
      const discard = page.getByRole("alertdialog", {
        name: "放弃未保存的修改？",
      });
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "放弃修改" }).click();
      await expect(page.getByRole("dialog")).not.toBeVisible({
        timeout: 3_000,
      });
    });

    await test.step("再次打开确认表单已重置", async () => {
      await page.getByRole("button", { name: "新建用户" }).click();
      await expect(page.getByRole("dialog")).toContainText("新建用户");
      await expect(page.locator("#create-username")).toHaveValue("");
      // 关闭对话框
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /取消/i })
        .click();
    });
  });

  test("用户状态 badge 显示", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("验证表格中状态列显示正常和停用", async () => {
      const table = page.locator('[data-slot="table"]');
      // 正常状态 badge 应存在
      const activeBadge = table
        .getByRole("cell")
        .filter({ hasText: "正常" })
        .first();
      await expect(activeBadge).toBeVisible({ timeout: 20_000 });
    });
  });

  test(
    "编辑用户不做修改直接保存",
    { tag: ["@crud", "@regression"] },
    async ({ page }) => {
      const username = uniqueId("nochange_user");
      const nickname = "无修改保存测试";

      await test.step("先创建一个测试用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");

        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");
        await page.locator("#create-email").fill("nochange@test.com");
        await page.locator("#create-phone").fill("13800138000");

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户创建成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
        createdUsernames.push(username);
      });

      await test.step("搜索并打开编辑，不做修改直接保存", async () => {
        const searchResponse = waitForApiResponse(page, "/sys-users");
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;

        const tableRows = page.locator(
          '[data-slot="table-body"] [data-slot="table-row"]',
        );
        // API 响应到达不代表表格已重渲染：若在列表刷新途中打开行操作菜单，
        // 菜单会被这次更新卸载，随后对菜单项的点击落空（#400 夜间 flake）。
        // 唯一用户名过滤后只应剩一行，等它落定再继续。
        await expect(tableRows).toHaveCount(1);

        const row = tableRows.filter({ hasText: username });
        await expect(row).toBeVisible({ timeout: 20_000 });

        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");

        // 不做任何修改，直接保存
        await expect(
          page.getByRole("dialog").getByRole("button", { name: "保存" }),
        ).toBeEnabled();
        await page.getByRole("button", { name: "保存" }).click();

        // 应成功保存，而非报错
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /更新成功|用户更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });
    },
  );

  test(
    "编辑用户对话框 - 关闭 Select 后对话框不应关闭",
    { tag: ["@crud"] },
    async ({ page }) => {
      // 创建一个测试用户
      const username = uniqueId("portal_user");
      const nickname = "Portal测试";

      await test.step("创建测试用户", async () => {
        await page.getByRole("button", { name: "新建用户" }).click();
        await expect(page.getByRole("dialog")).toContainText("新建用户");
        await page.locator("#create-username").fill(username);
        await page.locator("#create-nickname").fill(nickname);
        await page.locator("#create-password").fill("Str0ngPass123");
        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户创建成功|创建成功/ }),
        ).toBeVisible({ timeout: 20_000 });
        createdUsernames.push(username);
      });

      await test.step("搜索并打开编辑对话框", async () => {
        const searchResponse = page.waitForResponse(
          (resp) =>
            resp.url().includes("/sys-users") &&
            new URL(resp.url()).searchParams.get("keyword") === username &&
            resp.status() === 200,
          { timeout: 20_000 },
        );
        await page.getByPlaceholder("搜索用户名/昵称...").fill(username);
        await searchResponse;
        await expect(
          page
            .locator('[data-slot="table-body"] [data-slot="table-row"]')
            .filter({ hasText: username }),
        ).toBeVisible({ timeout: 20_000 });

        await openRowActions(page, username, "编辑用户");
        await expect(page.getByRole("dialog")).toContainText("编辑用户");
      });

      await test.step("打开部门 Select 后按 Escape，对话框不应关闭", async () => {
        await page.locator("#create-dept").click();
        await expect(
          page.getByRole("option", { name: "深圳总公司" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toBeVisible();
      });

      await test.step("选择部门后对话框保持打开，并可保存成功", async () => {
        await page.locator("#create-dept").click();
        await page.getByRole("option", { name: "深圳总公司" }).click();
        await expect(page.locator("#create-dept")).toContainText("深圳总公司");
        await expect(page.getByRole("dialog")).toBeVisible();

        await page.getByRole("button", { name: "保存" }).click();
        await expect(
          page
            .getByRole("listitem")
            .filter({ hasText: /用户更新成功|更新成功/ }),
        ).toBeVisible({ timeout: 20_000 });
      });
    },
  );
});
