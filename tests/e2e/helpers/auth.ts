import { type Page, expect, test as baseTest } from "@playwright/test";
import {
  E2E_ADMIN_PASSWORD,
  E2E_ADMIN_USERNAME,
  E2E_API_URL,
} from "../../shared/e2e-env";
import { capturePageState, formatPageState } from "../fixtures/page-state";
import { redactText } from "../fixtures/redact";
import {
  isDefaultAdminCredentials,
  syncAdminSessionToContext,
} from "./admin-session";

/**
 * 读取登录重试次数上限
 *
 * 重试会把「会话恢复类 flake」掩盖成一次成功：failOnFlakyTests 只看最终
 * 结果，看不到中间失败。因此每次重试都会记入测试注解（Playwright 报告
 * 可见）并在日志里明确标注，方便定位真实不稳定点。
 */
function resolveLoginRetries(fallback: number): number {
  const raw = Number(process.env["E2E_LOGIN_RETRIES"]);
  return Number.isInteger(raw) && raw >= 1 && raw <= 10 ? raw : fallback;
}

/** 把「本次登录发生了重试」记录到当前测试注解（报告里可见） */
function annotateLoginRetry(attempt: number, reason: string): void {
  console.warn(
    `⚠️ 登录在第 ${attempt} 次尝试失败后重试（flake 已记录）: ${reason.slice(0, 200)}`,
  );
  try {
    // 只在测试作用域内可用；工具脚本直接调用时会抛错，忽略即可
    baseTest.info().annotations.push({
      type: "login-retry",
      description: `第 ${attempt} 次登录尝试失败，已重试：${reason.slice(0, 200)}`,
    });
  } catch {
    // 非测试上下文
  }
}

interface LoginOptions {
  username?: string;
  password?: string;
  timeout?: number;
  retries?: number;
}

/**
 * 通过 API 登录并返回 access token（不经过 UI）
 *
 * 适用于 performance 测试等需要直接调用 API 的场景。
 * 默认通过 Vite proxy 发送请求（/api/auth/login → API /auth/login）。
 * 如果 proxy cookie 有问题，可设置 direct=true 直接请求后端端口。
 *
 * @param page Playwright Page 实例
 * @param options 登录选项
 * @returns access token 字符串
 * @throws 包含详细诊断信息的错误（状态码、响应体、当前 cookies）
 */
export async function loginViaApi(
  page: Page,
  options: LoginOptions & { direct?: boolean } = {},
): Promise<string> {
  const {
    username = E2E_ADMIN_USERNAME,
    password = E2E_ADMIN_PASSWORD,
    direct = false,
  } = options;
  // 默认管理员复用 worker 级共享会话（#329）：不重新登录，避免覆盖
  // 单会话策略下的 refreshTokenHash 并把已登录的页面踢下线。
  if (isDefaultAdminCredentials(username, password)) {
    return syncAdminSessionToContext(page.context());
  }
  // 直连 API 时没有 /api 前缀；通过 Vite 代理时才需要 /api
  const url = direct
    ? new URL("/auth/login", E2E_API_URL).toString()
    : "/api/auth/login";

  const resp = await page.request.post(url, {
    data: { username, password },
  });

  // 登录接口返回 200（见 auth.controller.ts 的 @HttpCode(200)），
  // 用 ok() 同时兼容成功状态码的变化，避免再次写死单个状态码。
  if (!resp.ok()) {
    // 收集诊断信息：响应体、状态码、当前页面 cookies
    let responseBody: string | undefined;
    try {
      responseBody = await resp.text();
    } catch {
      responseBody = "(读取失败)";
    }

    const cookies = await page.context().cookies();
    // 只输出 Cookie 名称，避免失败日志泄露 refresh/csrf token
    const cookieSummary = cookies.map((c) => c.name).join("; ");

    throw new Error(
      [
        `[loginViaApi] API 登录失败`,
        `  请求: POST ${url}`,
        `  账号: ${username}`,
        `  状态码: ${resp.status()} ${resp.statusText()}`,
        `  响应体: ${responseBody || "(空)"}`,
        `  当前 Cookies: ${cookieSummary || "(无)"}`,
        `  direct 模式: ${direct}`,
      ].join("\n"),
    );
  }

  const body = await resp.json();

  // 后端 ResponseTransformInterceptor 将响应包装为 { code, message, data }
  // 其中 accessToken 在 body.data.accessToken 中
  const data = body?.data ?? body;
  const accessToken: string = data?.accessToken;

  if (!accessToken) {
    throw new Error(
      `[loginViaApi] 登录响应缺少 accessToken\n` +
        `响应体:\n${JSON.stringify(body, null, 2)}\n` +
        `(检查路径: body.data.accessToken 或 body.accessToken)`,
    );
  }

  return accessToken;
}

/**
 * 使用指定账号登录系统（通过浏览器 UI）
 *
 * 内置重试机制，应对 API 尚未完全就绪的场景。
 * 登录失败时会抛出包含页面状态快照的详细错误信息。
 *
 * @param page Playwright Page 实例
 * @param options 登录选项
 */
export async function loginAs(
  page: Page,
  options: LoginOptions = {},
): Promise<void> {
  const {
    username = E2E_ADMIN_USERNAME,
    password = E2E_ADMIN_PASSWORD,
    timeout = 30_000, // 增加默认超时到 30 秒
    retries = resolveLoginRetries(3),
  } = options;

  // 在 navigation 之后等待侧边栏等认证后元素出现的最长等待时间
  const elementTimeout = timeout;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // 先通过 API 登录设置 cookies，比 UI 登录更可靠
      await loginViaApi(page, options);

      // Vite 代理极少数情况下只转发 csrf_token、漏掉 refresh_token；
      // 此时直接请求 API 端口重新登录，避免后续页面恢复会话失败。
      const hasRefreshCookie = (await page.context().cookies()).some(
        (cookie) => cookie.name === "refresh_token",
      );
      if (!hasRefreshCookie) {
        await loginViaApi(page, { ...options, direct: true });
        const refreshed = (await page.context().cookies()).some(
          (cookie) => cookie.name === "refresh_token",
        );
        if (!refreshed) {
          throw new Error("登录响应缺少 refresh_token Cookie");
        }
      }

      // 导航到仪表盘 — waitUntil: "domcontentloaded" 而非 "load"
      // "domcontentloaded" 更快，不需要等待所有资源加载完成
      await page.goto("/dashboard/default", {
        waitUntil: "domcontentloaded",
        timeout,
      });

      // 等待 DOM 完全加载
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 });

      // 等待 SPA 完成 restoreSession（refresh → getCurrentUser → setUser）
      // 用认证后出现的元素判断登录完成，而非 waitForLoadState("networkidle")
      // （websocket 问题）
      await page.locator('[data-slot="sidebar"]').waitFor({
        state: "visible",
        timeout: elementTimeout,
      });

      return;
    } catch (error) {
      if (attempt === retries) {
        // 最后兜底：API 登录 Cookie 偶发缺失时，走真实 UI 登录一次
        try {
          await page.goto("/auth/login", {
            waitUntil: "domcontentloaded",
            timeout,
          });
          await page.fill("#login-username", username);
          await page.fill("#login-password", password);
          await page.getByRole("button", { name: "登录" }).click();
          await page.waitForURL(/\/dashboard/, { timeout });
          await page.locator('[data-slot="sidebar"]').waitFor({
            state: "visible",
            timeout: elementTimeout,
          });
          return;
        } catch {
          // UI 兜底也失败，继续收集原始 API 登录失败诊断
        }

        const errorMessage =
          error instanceof Error ? error.message : String(error);

        // 尝试获取页面快照，失败时回退到原始错误信息
        let stateInfo = "";
        try {
          const state = await capturePageState(page);

          // 判断是 API 请求失败还是页面导航/渲染失败
          let failurePhase = "未知";
          let diagnostics = errorMessage;
          if (errorMessage.includes("[loginViaApi]")) {
            failurePhase = "API 登录请求";
            diagnostics = errorMessage;
          } else if (
            errorMessage.includes("sidebar") ||
            errorMessage.includes("waitFor") ||
            errorMessage.includes("Timeout") ||
            errorMessage.includes("locator") ||
            state.url === "about:blank"
          ) {
            failurePhase = `页面导航/渲染（goto → /dashboard + 等待 sidebar）`;
            diagnostics = [
              `当前 URL: ${state.url}`,
              `页面标题: "${state.title}"`,
              `页面就绪: ${state.readyState}`,
              `Cookies: ${state.cookies || "(无)"}`,
              `Auth storage: ${redactText(JSON.stringify(state.storageState))}`,
            ].join("\n    ");
          }

          stateInfo =
            `失败阶段: ${failurePhase}\n${diagnostics}\n\n` +
            `--- 完整页面快照 ---\n${formatPageState(state)}`;
        } catch (captureError) {
          // capturePageState 本身也可能失败（如页面已被关闭）
          stateInfo =
            `失败阶段: ${errorMessage.includes("[loginViaApi]") ? "API 登录请求" : "未知"}\n` +
            `${errorMessage}\n\n` +
            `(页面快照获取失败: ${captureError instanceof Error ? captureError.message : String(captureError)})`;
        }

        throw new Error(`登录失败（已重试 ${retries} 次）\n${stateInfo}`);
      }

      // 计算退避时间：第1次 2秒，第2次 4秒，第3次 6秒
      const backoffMs = attempt * 2000;
      annotateLoginRetry(
        attempt,
        error instanceof Error ? error.message : String(error),
      );
      console.warn(
        `⏳ 登录尝试 ${attempt}/${retries} 失败，等待 ${backoffMs / 1000}秒后重试...`,
      );

      // 清除页面状态，为重试做准备
      try {
        await page.context().clearCookies();
      } catch {
        // 忽略清除 cookies 失败
      }

      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
}

/**
 * 使用指定账号登录并导航到指定页面
 *
 * @param page Playwright Page 实例
 * @param path 登录后要导航到的页面路径
 * @param title 页面标题（用于等待页面加载完成）
 * @param options 登录选项
 */
export async function loginAndNavigate(
  page: Page,
  path: string,
  title: string,
  options: LoginOptions = {},
): Promise<void> {
  await loginAs(page, options);
  await page.goto(path);
  await expect(
    page.getByRole("main").locator('[data-slot="card-title"]'),
  ).toContainText(title, { timeout: 20_000 });
}

/**
 * 尝试登录，不抛出异常 — 返回 { success, reason }
 * 用于需要验证「登录失败」场景的测试
 */
export async function tryLogin(
  page: Page,
  username: string,
  password: string,
  timeout = 10_000,
): Promise<{ success: boolean; reason?: string }> {
  await page.goto("/auth/login", { waitUntil: "load" });
  await page.fill("#login-username", username);
  await page.fill("#login-password", password);
  await page.getByRole("button", { name: "登录" }).click();

  try {
    await page.waitForURL(/\/dashboard/, { timeout });
    return { success: true };
  } catch {
    const currentUrl = page.url();
    // 检查是否有 toast 错误提示
    const hasToast = await page
      .getByRole("listitem")
      .isVisible()
      .catch(() => false);
    const toastText = hasToast
      ? await page.getByRole("listitem").textContent()
      : null;

    if (hasToast && toastText) {
      return { success: false, reason: toastText };
    }
    return { success: false, reason: `停留在 ${currentUrl}` };
  }
}
