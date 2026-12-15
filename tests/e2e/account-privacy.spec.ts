/**
 * @file 账户隐私 E2E
 *
 * 覆盖 issue #68 的两个入口：
 * - 个人数据导出（账户页下载 JSON）
 * - 自助注销（一次性账号注销后无法再登录）
 */
import { test, expect } from "./fixtures/base";
import { loginAs, loginViaApi } from "./helpers/auth";

test.describe("账户隐私", () => {
  test(
    "账户页可导出个人数据",
    { tag: ["@auth"] },
    async ({ page }) => {
      await loginAs(page);
      await page.goto("/account");
      await expect(
        page.getByRole("heading", { name: "账户设置" }),
      ).toBeVisible();

      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "导出我的数据" }).click();
      const download = await downloadPromise;

      expect(download.suggestedFilename()).toMatch(
        /^account-data-\d{4}-\d{2}-\d{2}\.json$/,
      );
    },
  );

  test(
    "自助注销后账号无法再登录",
    { tag: ["@auth"] },
    async ({ page }) => {
      const suffix = Date.now();
      const username = `e2e_del_${suffix}`;
      const nickname = `E2E注销${suffix}`;
      const password = "E2eTest1234";

      await test.step("管理员创建一次性账号", async () => {
        const adminToken = await loginViaApi(page);
        const response = await page.request.post("/api/sys-users", {
          headers: { Authorization: `Bearer ${adminToken}` },
          data: {
            username,
            nickname,
            password,
            status: 1,
          },
        });
        expect(response.ok()).toBeTruthy();
      });

      await test.step("以一次性账号登录并打开账户页", async () => {
        await page.context().clearCookies();
        await loginAs(page, { username, password });
        await page.goto("/account");
        await expect(
          page.getByRole("heading", { name: "账户设置" }),
        ).toBeVisible();
      });

      await test.step("二次确认密码后注销", async () => {
        await page.getByRole("button", { name: "注销账号" }).click();
        await page.getByLabel("当前密码").fill(password);
        await page.getByRole("button", { name: "确认注销" }).click();
        await page.waitForURL("/auth/login");
      });

      await test.step("注销后无法再登录", async () => {
        const response = await page.request.post("/api/auth/login", {
          data: { username, password },
        });
        expect(response.status()).toBe(401);
      });
    },
  );
});
