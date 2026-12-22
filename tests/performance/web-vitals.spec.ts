/**
 * @file 关键页面 Web Vitals 性能预算
 *
 * 使用 Playwright 的 PerformanceObserver 在真实 Chromium 中采集：
 * - LCP：largest-contentful-paint 最后一次候选的 startTime（毫秒）
 * - CLS：layout-shift 中非用户输入触发的累计值
 * - INP：交互后 event timing 按 interactionId 分组取最大 duration（毫秒）
 *
 * 每个页面独立上下文采样 3 次取中位数，与 web-vitals-budget.json 对比；
 * 任一指标超限测试即失败。认证页通过 API 登录写入 Cookie 后整页导航，
 * 覆盖真实的「refresh → /auth/me + 菜单树 → 渲染」会话恢复首屏路径。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import {
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  E2E_API_URL,
  E2E_WEB_URL,
  WEB_VITALS_METRICS_TOKEN,
} from "../shared/e2e-env";
import {
  evaluateWebVitals,
  formatWebVitalsChecks,
  summarizeSamples,
  type WebVitalsBudgetFile,
  type WebVitalsCheck,
  type WebVitalsSample,
} from "../shared/web-vitals-budget.mjs";

const ROOT = process.cwd();
const budget = JSON.parse(
  readFileSync(
    path.resolve(ROOT, "tests/performance/web-vitals-budget.json"),
    "utf8",
  ),
) as WebVitalsBudgetFile;
const REPORT_FILE = path.resolve(ROOT, "test-results/web-vitals/report.json");

/** PerformanceObserver 采集到的原始数据 */
interface ProbeEvent {
  name: string;
  duration: number;
  interactionId: number;
}

interface ProbeState {
  lcp: number;
  cls: number;
  events: ProbeEvent[];
}

type ProbeWindow = Window & { __cwvProbe?: ProbeState };

/** 注入页面的 PerformanceObserver（通过 addInitScript 在每个文档执行） */
function installProbe(): void {
  const state: ProbeState = { lcp: 0, cls: 0, events: [] };
  (window as unknown as ProbeWindow).__cwvProbe = state;

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.startTime > state.lcp) state.lcp = entry.startTime;
    }
  }).observe({ type: "largest-contentful-paint", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const shift = entry as PerformanceEntry & {
        value: number;
        hadRecentInput?: boolean;
      };
      if (!shift.hadRecentInput) state.cls += shift.value;
    }
  }).observe({ type: "layout-shift", buffered: true });

  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const event = entry as PerformanceEntry & { interactionId?: number };
      state.events.push({
        name: event.name,
        duration: event.duration,
        interactionId: event.interactionId ?? 0,
      });
    }
  }).observe({
    type: "event",
    buffered: true,
    durationThreshold: 16,
  } as unknown as PerformanceObserverInit);
}

/** 读取当前页面探针数据 */
async function readProbe(page: Page): Promise<ProbeState> {
  return page.evaluate(() => {
    const state = (window as unknown as ProbeWindow).__cwvProbe;
    return state
      ? { lcp: state.lcp, cls: state.cls, events: [...state.events] }
      : { lcp: 0, cls: 0, events: [] };
  });
}

/**
 * 计算本次交互的 INP 近似值
 *
 * 同一 interactionId 的多个事件（pointerdown/click 等）取最大 duration，
 * 没有达到 Event Timing 上报阈值（16ms）时记为 0。
 */
function interactionLatency(events: ProbeEvent[]): number {
  const byInteraction = new Map<number, number>();
  for (const event of events) {
    if (!event.interactionId) continue;
    byInteraction.set(
      event.interactionId,
      Math.max(byInteraction.get(event.interactionId) ?? 0, event.duration),
    );
  }
  return Math.max(0, ...byInteraction.values());
}

/** 关键页面测量场景 */
interface PageScenario {
  authenticated: boolean;
  /** 等待首屏核心内容可见 */
  ready: (page: Page) => Promise<void>;
  /** 触发一次真实交互以采集 INP */
  interact: (page: Page) => Promise<void>;
}

const SCENARIOS: Record<string, PageScenario> = {
  "/auth/login": {
    authenticated: false,
    ready: async (page) => {
      await page.locator("#login-username").waitFor({ state: "visible" });
    },
    interact: async (page) => {
      await page.getByRole("button", { name: "显示密码" }).click();
    },
  },
  "/dashboard/default": {
    authenticated: true,
    ready: async (page) => {
      await page
        .getByRole("heading", { name: /^你好，/ })
        .waitFor({ state: "visible" });
    },
    interact: async (page) => {
      await page.locator('button[aria-label^="当前主题"]').click();
    },
  },
  "/system/users": {
    authenticated: true,
    ready: async (page) => {
      await page
        .getByRole("button", { name: "新建用户" })
        .waitFor({ state: "visible" });
      await page.locator("tbody tr").first().waitFor({ state: "visible" });
    },
    interact: async (page) => {
      await page.getByRole("button", { name: "新建用户" }).click();
    },
  },
};

/** 创建独立上下文；认证页通过 API 登录写入 Cookie */
async function createContext(
  browser: Browser,
  authenticated: boolean,
): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: E2E_WEB_URL });
  if (authenticated) {
    const response = await context.request.post("/api/auth/login", {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    });
    expect(response.ok(), `API 登录失败：${response.status()}`).toBe(true);
  }
  return context;
}

interface PageReport {
  page: string;
  samples: WebVitalsSample[];
  median: WebVitalsSample;
  checks: WebVitalsCheck[];
}

const pageReports: PageReport[] = [];

test.describe.configure({ mode: "serial" });

test.afterAll(() => {
  mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
  writeFileSync(
    REPORT_FILE,
    `${JSON.stringify(
      {
        sampleCount: budget.sampleCount,
        pages: pageReports,
      },
      null,
      2,
    )}\n`,
  );
});

for (const [route, pageBudget] of Object.entries(budget.pages)) {
  test(`${route} 的 LCP/INP/CLS 不超过预算`, async ({ browser }) => {
    const scenario = SCENARIOS[route];
    expect(scenario, `缺少 ${route} 的测量场景`).toBeDefined();

    const samples: WebVitalsSample[] = [];
    for (let i = 0; i < budget.sampleCount; i += 1) {
      const context = await createContext(
        browser,
        scenario?.authenticated ?? false,
      );
      try {
        const page = await context.newPage();
        await page.addInitScript(installProbe);
        await page.goto(route, { waitUntil: "load" });
        await scenario?.ready(page);
        // 等首屏内容与字体稳定后再读 LCP/CLS
        await page.waitForTimeout(500);
        const beforeInteraction = await readProbe(page);
        await scenario?.interact(page);
        await page.waitForTimeout(150);
        const afterInteraction = await readProbe(page);

        samples.push({
          lcpMs: beforeInteraction.lcp,
          inpMs: interactionLatency(afterInteraction.events),
          cls: afterInteraction.cls,
        });
        // 整页导航离开会触发 visibilitychange/pagehide，让生产构建里的
        // web-vitals 回调通过 fetch keepalive 真正上报到后端
        await page.goto("/privacy", { waitUntil: "load" });
        await page.waitForTimeout(100);
      } finally {
        await context.close();
      }
    }

    const summary = summarizeSamples(samples);
    const checks = evaluateWebVitals(summary, pageBudget);
    pageReports.push({ page: route, samples, median: summary, checks });

    console.log(
      `[web-vitals] ${route} 中位数：${JSON.stringify(summary)} 采样：${JSON.stringify(samples)}`,
    );
    for (const check of checks) {
      expect(check.ok, formatWebVitalsChecks(route, checks)).toBe(true);
    }
  });
}

test("生产构建上报的 LCP/INP/CLS 已进入 Prometheus 指标", async ({
  request,
}) => {
  const fetchMetrics = async () => {
    const response = await request.get(`${E2E_API_URL}/metrics`, {
      headers: { Authorization: `Bearer ${WEB_VITALS_METRICS_TOKEN}` },
    });
    expect(response.ok(), `/metrics 返回 ${response.status()}`).toBe(true);
    return response.text();
  };

  // keepalive 上报是异步的，轮询等待三类指标都出现样本
  await expect
    .poll(
      async () => {
        const text = await fetchMetrics();
        return [
          "web_vitals_lcp_seconds_count",
          "web_vitals_inp_seconds_count",
          "web_vitals_cls_count",
        ].every((metric) => {
          const match = new RegExp(
            `${metric}\\{route="[^"]+"\\} ([1-9]\\d*)`,
          ).exec(text);
          return match !== null;
        });
      },
      { timeout: 15_000 },
    )
    .toBe(true);
});
