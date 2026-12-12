import { test, expect } from "./fixtures/base";
import { loginAs } from "./helpers/auth";

/**
 * 页面加载性能基准（dev server 环境，阈值偏宽松）
 *
 * API 级性能基准在 tests/performance 中单独维护，使用直连 API + 预热，
 * 避免两套完全不同阈值的 API 性能测试同时存在。
 */
const PAGE_LOAD_THRESHOLD = 8_000;

function recordMetric(
  testInfo: { annotations: Array<{ type: string; description?: string }> },
  label: string,
  duration: number,
  threshold: number,
): void {
  testInfo.annotations.push({
    type: "performance",
    description: `${label} — ${duration.toFixed(0)}ms (阈值: ${threshold}ms)`,
  });
}

test.describe("页面加载性能", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page);
  });

  test(
    "仪表盘加载完整性能（含所有子请求）",
    { tag: ["@performance", "@slow"] },
    async ({ page }) => {
      const start = performance.now();
      await page.goto("/dashboard/default");
      await expect(page.locator('[data-slot="sidebar"]')).toBeVisible({
        timeout: 15_000,
      });
      const duration = performance.now() - start;

      expect(duration).toBeLessThan(PAGE_LOAD_THRESHOLD);
      recordMetric(
        test.info(),
        "仪表盘页面完整加载",
        duration,
        PAGE_LOAD_THRESHOLD,
      );
    },
  );

  test(
    "用户管理页面完整加载性能",
    { tag: ["@performance", "@slow"] },
    async ({ page }) => {
      const start = performance.now();
      await page.goto("/system/users");
      await expect(
        page.getByRole("main").locator('[data-slot="card-title"]'),
      ).toContainText("用户管理", { timeout: 15_000 });
      const duration = performance.now() - start;

      expect(duration).toBeLessThan(PAGE_LOAD_THRESHOLD);
      recordMetric(
        test.info(),
        "用户管理页面完整加载",
        duration,
        PAGE_LOAD_THRESHOLD,
      );
    },
  );
});
