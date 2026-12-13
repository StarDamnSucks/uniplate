import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";
import {
  apiCreateRole,
  apiDeleteRole,
  apiListOperationLogs,
  apiLogin,
  authHeaders,
} from "./helpers/api";
import { E2E_API_URL } from "../shared/e2e-env";
import { waitForApiResponse } from "./helpers/common";

/** 分页用例创建的角色，测试结束后清理 */
const createdRoleIds: string[] = [];

test.describe("操作日志 - 高级操作", () => {
  test.beforeEach(async ({ page, request }) => {
    const token = await apiLogin(request);
    // 保证详情/删除用例始终有数据，避免静默 skip
    const existing = await apiListOperationLogs(request, token);
    if (existing.total === 0) {
      await apiCreateRole(request, token, {
        roleName: "E2E 日志保底角色",
        roleKey: `e2e_log_seed_${Date.now()}`,
      });
    }

    await loginAs(page);
    await page.goto("/system/logs/operation");
    await expect(
      page.getByRole("main").locator('[data-slot="card-title"]'),
    ).toContainText("操作日志", { timeout: 20_000 });
  });

  test.afterEach(async ({ request }) => {
    const roleIds = createdRoleIds.splice(0);
    if (roleIds.length === 0) return;
    const token = await apiLogin(request);
    for (const roleId of roleIds) {
      await apiDeleteRole(request, token, roleId);
    }
  });

  test(
    "日志列表分页 - 真实翻页与每页条数",
    { tag: ["@crud"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const suffix = Date.now();

      // 预置 12 条角色操作日志，确保分页至少 2 页
      for (let i = 0; i < 12; i += 1) {
        const role = await apiCreateRole(request, token, {
          roleName: `E2E分页日志_${suffix}_${i}`,
          roleKey: `e2e_log_page_${suffix}_${i}`,
        });
        createdRoleIds.push(role.roleId);
      }

      // 等待异步日志落库
      await expect
        .poll(
          async () => {
            const logs = await apiListOperationLogs(request, token, {
              title: "角色管理",
              pageSize: 100,
            });
            return logs.total;
          },
          { timeout: 20_000, message: "分页日志未写入" },
        )
        .toBeGreaterThanOrEqual(12);

      const searchResponse = waitForApiResponse(page, "/sys-logs/operations");
      await page.getByPlaceholder("搜索标题").fill("角色管理");
      await searchResponse;

      const paginationInfo = page.getByText(/第 \d+ \/ \d+ 页，共 \d+ 条/);
      await expect(paginationInfo).toBeVisible({ timeout: 20_000 });
      const total = Number(
        (await paginationInfo.innerText()).match(/共 (\d+) 条/)?.[1] ?? "0",
      );
      expect(total).toBeGreaterThanOrEqual(12);
      const totalPages = Math.ceil(total / 10);
      expect(totalPages).toBeGreaterThanOrEqual(2);

      const rows = page.locator(
        '[data-slot="table-body"] [data-slot="table-row"]',
      );
      await expect(rows).toHaveCount(Math.min(10, total));

      // 日志行文本可能重复，用请求参数与响应体作为独立 oracle
      const nextBtn = page.getByRole("button", { name: "下一页" });
      await expect(nextBtn).toHaveAttribute("aria-disabled", "false");
      const nextResponse = page.waitForResponse(
        (resp) =>
          resp.url().includes("/sys-logs/operations") &&
          new URL(resp.url()).searchParams.get("pageNum") === "2",
        { timeout: 20_000 },
      );
      await nextBtn.click();
      const secondPage = await nextResponse;
      expect(secondPage.status()).toBe(200);
      const secondPageBody = await secondPage.json();
      expect(secondPageBody.data.pageNum).toBe(2);
      expect(secondPageBody.data.rows).toHaveLength(Math.min(10, total - 10));
      await expect(
        page.getByText(new RegExp(`第 2 / ${totalPages} 页，共 ${total} 条`)),
      ).toBeVisible({ timeout: 10_000 });
      await expect(rows).toHaveCount(Math.min(10, total - 10));

      // 切换每页 20 条后页码回到 1，且行数按 pageSize 收敛
      const sizeSelect = page.getByRole("combobox", { name: "每页条数" });
      await sizeSelect.click();
      const sizeResponse = page.waitForResponse(
        (resp) =>
          resp.url().includes("/sys-logs/operations") &&
          new URL(resp.url()).searchParams.get("pageSize") === "20",
        { timeout: 20_000 },
      );
      await page.getByRole("option", { name: "20" }).click();
      const sizedPage = await sizeResponse;
      const sizedBody = await sizedPage.json();
      expect(sizedBody.data.pageSize).toBe(20);

      await expect(
        page.getByText(
          new RegExp(`第 1 / ${Math.ceil(total / 20)} 页，共 ${total} 条`),
        ),
      ).toBeVisible({ timeout: 10_000 });
      await expect(rows).toHaveCount(Math.min(20, total));
    },
  );

  test("按模块/类型筛选", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("按业务类型筛选", async () => {
      // 点击业务类型下拉
      const businessTypeSelect = page
        .getByRole("combobox")
        .filter({ hasText: /全部业务|业务类型/ });
      await expect(businessTypeSelect).toBeVisible();

      await businessTypeSelect.click();
      await page
        .getByRole("option", { name: "新增" })
        .waitFor({ state: "visible" });

      // 先注册监听再点击，避免响应过快导致监听器错过请求
      const filterResponse = waitForApiResponse(page, "/sys-logs/operations");
      await page.getByRole("option", { name: "新增" }).click();
      await filterResponse;
    });

    await test.step("筛选后清空筛选条件", async () => {
      const clearResponse = waitForApiResponse(page, "/sys-logs/operations");
      await page.getByRole("button", { name: "清空筛选" }).click();
      await clearResponse;
    });
  });

  test("批量清理按钮存在", { tag: ["@crud"] }, async ({ page }) => {
    await test.step("验证批量清理按钮可见", async () => {
      const cleanupBtn = page.getByRole("button", { name: /批量清理/ });
      await expect(cleanupBtn).toBeVisible();
    });

    await test.step("点击批量清理打开对话框", async () => {
      await page.getByRole("button", { name: /批量清理/ }).click();
      // 含日期输入的表单使用 Dialog（项目约定），不是 AlertDialog
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("批量清理操作日志");
      await dialog.getByRole("button", { name: /取消/i }).click();
      await expect(dialog).not.toBeVisible();
    });
  });

  test("删除单条日志确认对话框", { tag: ["@crud"] }, async ({ page }) => {
    await expect(page.getByText("正在加载操作日志数据...")).toBeHidden({
      timeout: 10_000,
    });

    await expect(page.getByRole("alert")).toHaveCount(0);

    // 等待表格渲染出数据行或空态行，避免在加载状态误判为空
    const dataOrEmpty = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]:has([aria-label="删除操作日志"]), ' +
        '[data-slot="table-body"] [data-slot="table-row"]:has-text("暂无操作日志数据")',
    );
    await expect(dataOrEmpty.first()).toBeVisible({ timeout: 10_000 });

    // 检查表格中是否有日志行
    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]:has([aria-label="删除操作日志"])',
    );
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });

    {
      await test.step("点击第一行的删除按钮", async () => {
        const firstRow = rows.first();
        const deleteBtn = firstRow.getByRole("button", { name: /删除/ });
        await deleteBtn.click();
      });

      await test.step("验证删除确认对话框", async () => {
        await expect(page.getByRole("alertdialog")).toContainText(
          "删除操作日志",
        );
        // 关闭对话框
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: /取消/i })
          .click();
        await expect(page.getByRole("alertdialog")).not.toBeVisible();
      });
    }
  });

  test(
    "删除保留期内的单条日志应提示 7 天限制",
    { tag: ["@crud", "@destructive"] },
    async ({ page, request }) => {
      const token = await apiLogin(request);
      const latest = await apiListOperationLogs(request, token, {
        pageSize: 1,
      });
      const targetId = latest.rows[0]?.operationId;
      expect(targetId, "操作日志为空，无法执行删除").toBeTruthy();

      const firstRow = page
        .locator('[data-slot="table-body"] [data-slot="table-row"]')
        .first();
      await expect(firstRow).toBeVisible({ timeout: 20_000 });
      await firstRow.getByRole("button", { name: "删除操作日志" }).click();
      await expect(page.getByRole("alertdialog")).toContainText("删除操作日志");
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "删除", exact: true })
        .click();

      // 单条物理删除只允许超过 7 天保留期的日志
      await expect(
        page.getByRole("listitem").filter({ hasText: /7 天/ }),
      ).toBeVisible({ timeout: 20_000 });

      // 独立 oracle：保留期内日志仍然可读
      const response = await request.get(
        `${E2E_API_URL}/sys-logs/operations/${targetId}`,
        { headers: authHeaders(token) },
      );
      expect(response.status()).toBe(200);
    },
  );

  test("日志详情弹窗", { tag: ["@crud"] }, async ({ page }) => {
    await expect(page.getByText("正在加载操作日志数据...")).toBeHidden({
      timeout: 10_000,
    });

    await expect(page.getByRole("alert")).toHaveCount(0);

    // 等待表格渲染出数据行或空态行，避免在加载状态误判为空
    const dataOrEmpty = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]:has([aria-label="查看日志详情"]), ' +
        '[data-slot="table-body"] [data-slot="table-row"]:has-text("暂无操作日志数据")',
    );
    await expect(dataOrEmpty.first()).toBeVisible({ timeout: 10_000 });

    const rows = page.locator(
      '[data-slot="table-body"] [data-slot="table-row"]:has([aria-label="查看日志详情"])',
    );
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });

    {
      await test.step("点击第一行的详情按钮", async () => {
        const firstRow = rows.first();
        const detailResponse = page.waitForResponse(
          (response) =>
            /\/sys-logs\/operations\/\d+$/.test(response.url()) &&
            response.request().method() === "GET",
        );
        // 详情按钮使用 name 属性定位（Eye 图标）
        const detailBtn = firstRow.getByRole("button", { name: /详情/ });
        await detailBtn.click();
        const response = await detailResponse;
        const body = await response.json();
        expect(body.data).toHaveProperty("operationParam");
        expect(body.data).toHaveProperty("operationResult");
        expect(body.data).toHaveProperty("errorStack");
      });

      await test.step("验证详情弹窗展示完整信息", async () => {
        await expect(page.getByRole("dialog")).toContainText("操作日志详情");
        // 验证关键字段出现
        await expect(page.getByRole("dialog")).toContainText("标题");
        await expect(page.getByRole("dialog")).toContainText("操作人");
        await expect(page.getByRole("dialog")).toContainText("业务类型");
        await expect(page.getByRole("dialog")).toContainText("耗时");
        await expect(page.getByRole("dialog")).toContainText("IP");
        await expect(page.getByRole("dialog")).toContainText("操作时间");
      });

      await test.step("关闭详情弹窗", async () => {
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "关闭" })
          .first()
          .click();
        await expect(page.getByRole("dialog")).not.toBeVisible();
      });
    }
  });
});
