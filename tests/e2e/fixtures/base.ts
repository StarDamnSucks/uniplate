/// <reference types="node" />

/**
 * 自定义 Playwright 测试 fixture
 *
 * 在基础 test 之上增加了自动诊断收集能力：
 * - 控制台错误（console.error / page error）
 * - 网络请求失败
 * - HTTP 5xx 响应
 * - 测试失败时自动输出诊断摘要到控制台
 *
 * 所有 spec 文件应从本文件导入 test 和 expect，而不是从 @playwright/test 直接导入。
 */
import { test as baseTest, expect } from "@playwright/test";
import { writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { redactCookies, redactText } from "./redact";
import { disposeAdminSession } from "../helpers/admin-session";

/**
 * 收集页面运行时的诊断信息
 */
export type CollectedDiagnostics = {
  /** 控制台错误消息 */
  consoleErrors: string[];
  /** 页面抛出的 JS 异常 */
  pageErrors: string[];
  /** 失败的 HTTP 请求 */
  failedRequests: string[];
  /** 服务端错误响应 (>=500) */
  serverErrors: string[];
};

// 扩展基础 test，注入 auto 诊断 fixture
export const test = baseTest.extend<
  {
    diagnostics: CollectedDiagnostics;
    debugLogger: void;
    /**
     * 允许本用例产生运行时诊断（页面异常 / 5xx / 请求失败）。
     *
     * 通过用例默认会因这三类信号失败：此前只在失败时打印诊断，
     * 页面抛异常或接口 500 的用例仍可能变绿。仅「故意模拟故障」的
     * 用例才显式开启。
     */
    allowRuntimeDiagnostics: boolean;
  },
  {
    /** worker 结束时释放管理员共享会话的 APIRequestContext */
    _adminSessionCleanup: void;
  }
>({
  _adminSessionCleanup: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixture 要求第一个参数为空解构
    async ({}, use) => {
      await use();
      await disposeAdminSession();
    },
    { scope: "worker", auto: true },
  ],

  allowRuntimeDiagnostics: [false, { option: true }],

  diagnostics: [
    async ({ page, allowRuntimeDiagnostics }, use) => {
      const diag: CollectedDiagnostics = {
        consoleErrors: [],
        pageErrors: [],
        failedRequests: [],
        serverErrors: [],
      };

      // 捕获 console.error / console.warn
      page.on("console", (msg) => {
        if (msg.type() === "error" || msg.type() === "warning") {
          const location = msg.location()
            ? ` (${msg.location().url}:${msg.location().lineNumber})`
            : "";
          diag.consoleErrors.push(`[${msg.type()}]${location} ${msg.text()}`);
        }
      });

      // 捕获页面未捕获的 JS 异常
      page.on("pageerror", (err) => {
        diag.pageErrors.push(`${err.message}\n${err.stack?.slice(0, 300)}`);
      });

      // 捕获网络请求失败（导航/关闭页面导致的 ERR_ABORTED 属正常取消，不计入运行时错误）
      page.on("requestfailed", (req) => {
        const errorText = req.failure()?.errorText || "未知错误";
        if (errorText === "net::ERR_ABORTED") return;
        diag.failedRequests.push(
          `${req.method()} ${new URL(req.url()).pathname} — ${errorText}`,
        );
      });

      // 捕获 5xx 服务端错误响应
      page.on("response", (res) => {
        if (res.status() >= 500) {
          diag.serverErrors.push(
            `[${res.status()}] ${res.request().method()} ${new URL(res.url()).pathname}`,
          );
        }
      });

      await use(diag);

      // 测试结束后，如果失败则输出诊断摘要
      const workerInfo = baseTest.info();
      const hasRuntimeErrors =
        diag.serverErrors.length > 0 ||
        diag.pageErrors.length > 0 ||
        diag.failedRequests.length > 0;
      if (
        workerInfo.status === "failed" ||
        workerInfo.status === "timedOut" ||
        workerInfo.status === "interrupted" ||
        (workerInfo.status === "skipped" && hasRuntimeErrors)
      ) {
        const output: string[] = [];

        // 页面状态快照（URL、标题、cookie 摘要）
        try {
          const currentUrl = workerInfo.project.use?.baseURL ?? "";
          const pageUrl = page.url();
          output.push("【页面状态】");
          output.push(`  URL: ${pageUrl}`);
          output.push(`  BaseURL: ${currentUrl}`);
          // Cookie 摘要（只记录名称，不记录值）
          const cookies = await page.context().cookies();
          const cookieSummary = redactCookies(cookies);
          if (cookieSummary) {
            output.push(`  Cookies:\n    ${cookieSummary}`);
          } else {
            output.push("  Cookies: (无)");
          }
          // localStorage 摘要
          try {
            const token = await page.evaluate(() => {
              try {
                const auth = localStorage.getItem("auth-storage");
                if (auth) {
                  const parsed = JSON.parse(auth);
                  const state = parsed.state || parsed;
                  return {
                    hasAccessToken: !!state.accessToken,
                    isAuthenticated: !!state.isAuthenticated,
                    isReady: !!state.isReady,
                  };
                }
                return null;
              } catch {
                return { parseError: true };
              }
            });
            if (token) {
              output.push("  Auth State (localStorage):");
              output.push(
                `    accessToken: ${token.hasAccessToken ? "✅ 存在" : "❌ 缺失"}`,
              );
              output.push(`    isAuthenticated: ${token.isAuthenticated}`);
              output.push(`    isReady: ${token.isReady}`);
            }
          } catch {
            // 页面可能已关闭
          }
        } catch {
          // 页面可能已关闭
        }

        if (diag.failedRequests.length > 0) {
          output.push("【网络请求失败】");
          output.push(...diag.failedRequests.map((r) => `  • ${r}`));
        }
        if (diag.serverErrors.length > 0) {
          output.push("【服务端 5xx 错误】");
          output.push(...diag.serverErrors.map((r) => `  • ${r}`));
        }
        if (diag.consoleErrors.length > 0) {
          output.push("【控制台错误/警告】");
          output.push(...diag.consoleErrors.map((r) => `  • ${r}`));
        }
        if (diag.pageErrors.length > 0) {
          output.push("【页面 JS 异常】");
          output.push(...diag.pageErrors.map((r) => `  • ${r}`));
        }
        if (output.length > 0) {
          console.log(`\n❌ 测试失败: ${workerInfo.titlePath.join(" › ")}`);
          console.log(output.join("\n"));
          console.log();
        }
      }

      // 通过用例也必须自查诊断：页面抛异常或接口 500 时，用例本身
      // 往往仍然「可见/可点」而变绿，问题会一直隐藏到线上。
      // 故障演练用例可通过 allowRuntimeDiagnostics 显式豁免；
      // 若既有噪声导致大面积变红，可用 E2E_ALLOW_RUNTIME_DIAGNOSTICS=1 临时放行
      // （仍是显式开关，不会默默失去覆盖）。
      //
      // 刻意不把 failedRequests 纳入判定：列表 AbortController 取消
      // （切页/卸载）在 Chromium 里可能报 net::ERR_FAILED 等非 ERR_ABORTED
      // 文案，属于预期取消，纳入会让正常用例随机变红。
      const blockingErrors = [
        ...diag.pageErrors.map((item) => `页面异常: ${item.split("\n")[0]}`),
        ...diag.serverErrors.map((item) => `服务端错误: ${item}`),
      ];
      if (blockingErrors.length > 0) {
        // 无论通过与否都记入报告，便于定位既有噪声
        try {
          workerInfo.annotations.push({
            type: "runtime-diagnostics",
            description: blockingErrors.join("; ").slice(0, 500),
          });
        } catch {
          // 注解写入失败不影响判定
        }
      }
      const allowByEnv = process.env["E2E_ALLOW_RUNTIME_DIAGNOSTICS"] === "1";
      if (
        workerInfo.status === "passed" &&
        blockingErrors.length > 0 &&
        !allowRuntimeDiagnostics &&
        !allowByEnv
      ) {
        throw new Error(
          "用例通过但存在运行时错误（如为故障演练，请设置 allowRuntimeDiagnostics）:\n" +
            blockingErrors.map((item) => `  • ${item}`).join("\n"),
        );
      }
    },
    { auto: true },
  ],

  /**
   * 详细调试日志 — 记录所有控制台输出 + 网络请求/响应详情
   *
   * - 控制台输出（所有级别，带时间戳）
   * - 网络请求（方法 + URL）
   * - 网络响应（状态码 + URL + HTTP 方法 + JSON 响应体）
   * - 请求失败（错误信息）
   *
   * 日志会同时写入两个地方：
   *   1. 文件系统：test-results/debug-logs/<test-file>/<test-title>.log
   *   2. 测试报告：Playwright HTML Report → Attachments → debug-log
   */
  debugLogger: [
    async ({ page }, use, testInfo) => {
      // 同步日志（请求行、响应状态行、控制台、请求失败）
      const syncLogs: string[] = [];
      // 需要后续读取响应体的响应引用（避免在 page.on 中做 async 操作）
      const pendingBodies: Array<{
        index: number;
        res: ReturnType<typeof page.waitForResponse> extends Promise<infer R>
          ? R
          : never;
      }> = [];

      // ── 控制台输出 ──
      page.on("console", (msg) => {
        const time = new Date().toISOString().slice(11, 23);
        syncLogs.push(`[${time}] [CONSOLE:${msg.type()}] ${msg.text()}`);
      });

      // ── 网络请求 ──
      page.on("request", (req) => {
        const url = req.url();
        if (!url.startsWith("http")) return;
        const time = new Date().toISOString().slice(11, 23);
        try {
          const u = new URL(url);
          // 跳过 Vite HMR 和 websocket 噪音
          if (
            u.pathname.includes("/@vite") ||
            u.pathname.includes("/@react-refresh") ||
            u.pathname.includes("/@fs/")
          )
            return;
          if (u.pathname.match(/\.(js|css|tsx?|map|ico|png|svg|woff2?)$/))
            return;
          let line = `[${time}] [REQ] ${req.method()} ${u.pathname}${u.search}`;

          // 记录请求头中的关键字段（仅 auth、content-type）
          const headers = req.headers();
          const importantHeaders: string[] = [];
          if (headers["authorization"])
            importantHeaders.push("Authorization: [REDACTED]");
          if (headers["content-type"])
            importantHeaders.push(`Content-Type: ${headers["content-type"]}`);
          if (headers["x-csrf-token"])
            importantHeaders.push("X-CSRF-Token: [REDACTED]");
          if (importantHeaders.length > 0) {
            line += `\n  Headers: ${importantHeaders.join(", ")}`;
          }

          // 记录请求体（所有方法，截断超过 3000 字符的内容）
          try {
            const body = req.postData();
            if (body) {
              const redacted = redactText(body);
              const truncated =
                redacted.length > 3000
                  ? redacted.slice(0, 3000) + "\n      ...(请求体截断)"
                  : redacted;
              line += `\n  请求体: ${truncated}`;
            }
          } catch {
            // 某些请求（如 redirect）postData 不可读
          }
          syncLogs.push(line);
        } catch {
          syncLogs.push(`[${time}] [REQ] ${req.method()} ${url}`);
        }
      });

      // ── 网络响应 ──
      page.on("response", (res) => {
        const url = res.url();
        if (!url.startsWith("http")) return;
        const time = new Date().toISOString().slice(11, 23);
        try {
          const u = new URL(url);
          // 跳过静态资源和 Vite HMR
          if (
            u.pathname.includes("/@vite") ||
            u.pathname.includes("/@react-refresh") ||
            u.pathname.includes("/@fs/")
          )
            return;
          if (u.pathname.match(/\.(js|css|tsx?|map|ico|png|svg|woff2?)$/))
            return;
          // 同步记录状态行
          syncLogs.push(
            `[${time}] [RES] ${res.status()} ${res.request().method()} ${u.pathname}${u.search}`,
          );
          // 保存几乎所有非静态资源的响应体引用
          // 包括 JSON、text、甚至 HTML（对于错误诊断很有用）
          pendingBodies.push({
            index: syncLogs.length - 1,
            res: res as any,
          });
        } catch {
          syncLogs.push(`[${time}] [RES] ${res.status()} ${url}`);
        }
      });

      // ── 请求失败 ──
      page.on("requestfailed", (req) => {
        const url = req.url();
        if (!url.startsWith("http")) return;
        const time = new Date().toISOString().slice(11, 23);
        const errText = req.failure()?.errorText || "未知错误";
        try {
          const u = new URL(url);
          syncLogs.push(
            `[${time}] [FAIL] ${req.method()} ${u.pathname}${u.search} — ${errText}`,
          );
        } catch {
          syncLogs.push(`[${time}] [FAIL] ${req.method()} ${url} — ${errText}`);
        }
      });

      await use();

      // 只在失败时读写和附加完整日志，避免报告膨胀和凭据进入成功产物
      if (testInfo.status === "passed" || testInfo.status === "skipped") {
        return;
      }

      // ── 测试结束后，读取响应体并追加到日志 ──
      for (const { index, res } of pendingBodies) {
        try {
          const ct = res.headers()["content-type"] || "";
          // 非文本响应跳过（图片、字体等）
          if (
            !ct.includes("json") &&
            !ct.includes("text") &&
            !ct.includes("html") &&
            !ct.includes("xml")
          ) {
            syncLogs[index] += `\n  响应体: (二进制, ${ct})`;
            continue;
          }
          const body = await res.text();
          if (!body) {
            syncLogs[index] += `\n  响应体: (空)`;
            continue;
          }
          // JSON/表单文本统一脱敏后再格式化
          const display = redactText(body);
          const truncated =
            display.length > 4000
              ? display.slice(0, 4000) + "\n  ...(响应体截断)"
              : display;
          syncLogs[index] += `\n  响应体: ${truncated}`;
        } catch {
          syncLogs[index] += `\n  响应体: (读取失败)`;
        }
      }

      if (syncLogs.length === 0) return;

      const logContent = syncLogs.join("\n");

      // 1. 写入 HTML 报告附件（仅失败时）
      await testInfo.attach("debug-log", {
        body: logContent,
        contentType: "text/plain",
      });

      // 2. 仅测试失败时写入文件系统（成功/跳过已在上面 return）
      const safeTitle = testInfo.title
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 100);
      const specName =
        testInfo.file
          ?.replace(/.*\/tests\/e2e\//, "")
          .replace(/\.spec\.ts$/, "") || "unknown";

      // 2a. 写入 debug-logs 子目录
      const logDir = join(
        process.cwd(),
        "test-results",
        "debug-logs",
        specName,
      );
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, `${safeTitle}.log`), logContent, "utf-8");

      // 2b. 同时写入与 trace.zip 同级的目录
      //     （VS Code 的 error-context.md 可能在 fixture teardown 之后才生成，
      //     因此独立写入一份完整日志，确保请求/响应数据不会丢失）
      const titlePath = testInfo.titlePath;
      const restParts = titlePath
        .filter((p) => !p.includes(".spec."))
        .join("-")
        .replace(/\s+/g, "-");
      const errorDirName = `${specName}-${restParts}`;
      const errorDir = join(process.cwd(), "test-results", errorDirName);

      // 写入独立调试日志（与 trace.zip 同级，方便查找）
      if (existsSync(errorDir)) {
        writeFileSync(join(errorDir, "debug-log.txt"), logContent, "utf-8");

        // 同时尝试追加到 error-context.md（如果 VS Code 扩展已生成）
        const errorContextPath = join(errorDir, "error-context.md");
        if (existsSync(errorContextPath)) {
          try {
            appendFileSync(
              errorContextPath,
              `\n\n## Debug Log（网络请求/响应/控制台）\n\n\`\`\`\n${logContent}\n\`\`\`\n`,
              "utf-8",
            );
          } catch {
            // 并发写入失败时忽略
          }
        }
      }
    },
    { auto: true },
  ],
});

export { expect };
