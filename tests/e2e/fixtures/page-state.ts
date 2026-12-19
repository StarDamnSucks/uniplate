/**
 * 页面状态快照 — 在测试失败时提供详细的当前页面信息
 */
import { type Page } from "@playwright/test";

import { redactText } from "./redact";

export interface PageStateSnapshot {
  url: string;
  title: string;
  visibleText: string;
  htmlSnippet: string;
  /** localStorage 关键键值（token、user 等） */
  storageState: Record<string, string | null>;
  /** sessionStorage 关键键值 */
  sessionState: Record<string, string | null>;
  /** document.cookie */
  cookies: string;
  /** 页面就绪状态 */
  readyState: string;
}

/**
 * 安全的 page.evaluate — 优雅处理 about:blank / 跨域页面的 SecurityError
 */
async function safeEvaluate<T>(
  page: Page,
  fn: () => T,
  fallback: T,
): Promise<T> {
  try {
    return await page.evaluate(fn);
  } catch {
    return fallback;
  }
}

/**
 * 获取当前页面的状态快照，用于诊断测试失败原因
 *
 * 注意：全部 page.evaluate 调用都有外层 try/catch 保护，
 * 防止 about:blank / 跨域页面抛出 SecurityError 掩盖原始失败原因。
 */
export async function capturePageState(page: Page): Promise<PageStateSnapshot> {
  const url = page.url();
  const title = await page.title().catch(() => "(获取标题失败)");

  // 获取页面可见文本
  const visibleText = await page
    .locator("body")
    .innerText()
    .then((t) => t.slice(0, 2000))
    .catch(() => "(无 body 元素)");

  // 获取关键元素的 HTML 片段
  const htmlSnippet = await safeEvaluate(
    page,
    () => {
      const selectors = [
        "form",
        '[role="dialog"]',
        '[role="alertdialog"]',
        "[data-sonner-toast]",
        '[aria-invalid="true"]',
        ".error",
        '[class*="error"]',
        '[class*="toast"]',
        "[data-loading]",
        '[aria-busy="true"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el) return el.outerHTML.slice(0, 2000);
      }
      return "(无关键元素)";
    },
    "(安全限制-无法获取 HTML)",
  );

  // 收集 localStorage — 外层 try/catch 防止 about:blank 抛出 SecurityError
  const storageState = await safeEvaluate(
    page,
    () => {
      const keys = [
        "auth-storage",
        "accessToken",
        "refreshToken",
        "user",
        "preferences-storage",
        "theme",
      ];
      const result: Record<string, string | null> = {};
      for (const key of keys) {
        try {
          const val = localStorage.getItem(key);
          result[key] = val ? val.slice(0, 500) : null;
        } catch {
          result[key] = "(读取失败)";
        }
      }
      return result;
    },
    Object.fromEntries(
      [
        "auth-storage",
        "accessToken",
        "refreshToken",
        "user",
        "preferences-storage",
        "theme",
      ].map((k) => [k, "(安全限制-无法访问)"] as [string, string]),
    ) as Record<string, string | null>,
  );

  // 诊断日志可能进入 CI 报告，token 一律脱敏
  for (const key of Object.keys(storageState)) {
    const value = storageState[key];
    if (value) {
      storageState[key] = redactText(value);
    }
  }

  // 收集 sessionStorage
  const sessionState = await safeEvaluate(
    page,
    () => {
      const result: Record<string, string | null> = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key) {
          try {
            result[key] = sessionStorage.getItem(key)?.slice(0, 300) ?? null;
          } catch {
            result[key] = "(读取失败)";
          }
        }
      }
      return result;
    },
    {},
  );

  for (const key of Object.keys(sessionState)) {
    const value = sessionState[key];
    if (value) {
      sessionState[key] = redactText(value);
    }
  }

  // 收集 cookies — 只保留名称，避免 csrf_token 等可读 Cookie 进入报告
  const cookies = await safeEvaluate(
    page,
    () =>
      document.cookie
        .split(";")
        .map((item) => item.trim().split("=")[0])
        .filter(Boolean)
        .join("; "),
    "(安全限制-无法访问)",
  );

  // 页面就绪状态
  const readyState = await safeEvaluate(
    page,
    () => document.readyState,
    "(未知)",
  );

  return {
    url,
    title,
    visibleText,
    htmlSnippet,
    storageState,
    sessionState,
    cookies,
    readyState,
  };
}

/**
 * 将页面状态格式化为可读的诊断字符串
 */
export function formatPageState(state: PageStateSnapshot): string {
  const lines: string[] = [
    `当前 URL: ${state.url}`,
    `页面标题: ${state.title}`,
    `页面就绪状态: ${state.readyState}`,
    `Cookie: ${state.cookies || "(无)"}`,
  ];

  // localStorage 摘要
  const storageEntries = Object.entries(state.storageState).filter(
    ([, v]) => v !== null,
  );
  if (storageEntries.length > 0) {
    lines.push(
      `--- localStorage ---`,
      ...storageEntries.map(
        ([k, v]) => `  ${k}: ${v!.length > 200 ? v!.slice(0, 200) + "..." : v}`,
      ),
    );
  }

  // sessionStorage 摘要
  const sessionEntries = Object.entries(state.sessionState).filter(
    ([, v]) => v !== null,
  );
  if (sessionEntries.length > 0) {
    lines.push(
      `--- sessionStorage ---`,
      ...sessionEntries.map(([k, v]) => `  ${k}: ${v!.slice(0, 200)}`),
    );
  }

  lines.push(`--- 页面可见文本 (前 2000 字符) ---`, state.visibleText);

  if (state.htmlSnippet !== "(无关键元素)") {
    lines.push(`--- 关键元素 HTML ---`, state.htmlSnippet);
  }

  return lines.join("\n");
}

/**
 * 检查当前页面是否有某个文本可见，如果没有则抛出详细错误
 */
export async function expectVisibleText(
  page: Page,
  text: string,
  timeout = 5_000,
): Promise<void> {
  try {
    await page.getByText(text).waitFor({ timeout });
  } catch {
    const state = await capturePageState(page);
    throw new Error(
      `预期文本 "${text}" 未在页面中出现\n\n${formatPageState(state)}`,
    );
  }
}
