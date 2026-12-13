/**
 * @file 共享 API-only Playwright fixture
 *
 * 性能套件只直连 API，不需要页面诊断；从 shared 入口导入，
 * 避免回落到 `@playwright/test` 而绕过共享资产约定。
 */
export { test, expect } from "@playwright/test";
export type { APIRequestContext } from "@playwright/test";
