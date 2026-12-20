/**
 * @file 已登录的 E2E 测试 fixture（管理员共享会话）
 *
 * 使用本文件的 spec 中，每个用例拿到的 `page` 已经带上管理员会话：
 * - 每个用例仍使用独立的 BrowserContext（数据、localStorage 互不污染）；
 * - 管理员登录在整个 worker 内只发生一次（见 helpers/admin-session.ts），
 *   通过共享会话的 Cookie 与拦截 `/api/auth/refresh` 复用，不再每个用例
 *   重复「API 登录 → 跳 dashboard → 等 sidebar」；
 * - 会话状态只保存在当前 worker 进程内存中，不跨 shard / worker 共享，
 *   遵守单会话策略。
 *
 * 需要验证登录失败/登录页、切换用户、登出等认证语义的用例仍从
 * `./base` 导入并显式调用 `loginAs()` / `tryLogin()`，行为保持不变。
 */
import { test as baseTest, expect as baseExpect } from "./base";
import {
  getAdminSession,
  installAdminRefreshRoute,
} from "../helpers/admin-session";

export const test = baseTest.extend<{
  /** 自动为每个已登录用例的上下文安装共享会话刷新拦截 */
  _adminAuthRoute: void;
}>({
  // 用共享会话的 Cookie 初始化每个用例的 BrowserContext；
  // Playwright 会在创建 context 时读取该 fixture 的值。
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture 要求第一个参数为空解构
  storageState: async ({}, use) => {
    const session = await getAdminSession();
    await use({ cookies: session.cookies, origins: [] });
  },

  _adminAuthRoute: [
    async ({ context }, use) => {
      await installAdminRefreshRoute(context);
      await use();
    },
    { auto: true },
  ],
});

export { baseExpect as expect };
