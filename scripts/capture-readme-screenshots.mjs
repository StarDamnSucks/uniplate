/**
 * 生成 README 用的登录页与仪表盘截图。
 *
 * 前置条件：
 *   - PostgreSQL / Redis 已启动，且已完成 migrate + seed
 *   - admin-api（http://localhost:8080）与 admin-web（http://localhost:8081）已运行
 *
 * 用法：
 *   node scripts/capture-readme-screenshots.mjs
 *   SCREENSHOT_BASE_URL=http://localhost:8081 node scripts/capture-readme-screenshots.mjs
 */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const BASE_URL = process.env.SCREENSHOT_BASE_URL ?? "http://localhost:8081";
const OUTPUT_DIR = "docs/images";
const USERNAME = process.env.SCREENSHOT_USERNAME ?? "admin";
const PASSWORD = process.env.SCREENSHOT_PASSWORD ?? "admin123";

mkdirSync(OUTPUT_DIR, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});

try {
  // 登录页：等待表单渲染完成后截图
  await page.goto(`${BASE_URL}/auth/login`, { waitUntil: "load" });
  await page.locator("#login-username").waitFor({ state: "visible" });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUTPUT_DIR}/login.png` });

  // 登录并进入仪表盘
  await page.locator("#login-username").fill(USERNAME);
  await page.locator("#login-password").fill(PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/dashboard/default", { timeout: 30_000 });
  await page.locator("h1").first().waitFor({ state: "visible" });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUTPUT_DIR}/dashboard.png` });
} finally {
  await browser.close();
}

console.log(`已生成 ${OUTPUT_DIR}/login.png 与 ${OUTPUT_DIR}/dashboard.png`);
