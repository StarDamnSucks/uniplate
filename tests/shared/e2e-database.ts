/**
 * @file Playwright 测试数据库配置
 *
 * 所有 Playwright 套件（E2E/安全/性能/可访问性/视觉）统一使用独立测试库，
 * 避免登录、CRUD 等测试数据污染本地开发库 uniplate。
 *
 * - 只认 `E2E_DATABASE_URL`，缺省为 `uniplate_e2e`
 * - `CI=1` 不再回退到 `DATABASE_URL`（防止误连开发库）
 * - 库名/主机守卫在模块加载时执行
 */
import {
  assertTestDatabaseUrl,
  resolveE2eDatabaseUrl,
} from "./e2e-target.mjs";

export const E2E_DATABASE_URL = assertTestDatabaseUrl(
  resolveE2eDatabaseUrl(),
).databaseUrl;
