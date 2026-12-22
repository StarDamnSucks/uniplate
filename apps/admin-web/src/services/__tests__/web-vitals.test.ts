import { afterEach, describe, expect, it, vi } from "vitest";

import { reportWebVital, resolveWebVitalEndpoint } from "../web-vitals";

const payload = {
  metric: "lcp" as const,
  value: 1800,
  route: "/dashboard/default" as const,
};

describe("Web Vitals 上报服务", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("默认走 /api 同源代理并拼接上报路径", () => {
    expect(resolveWebVitalEndpoint()).toBe("/api/metrics/web-vitals");
  });

  it("使用 VITE_API_BASE_URL 并去掉末尾斜杠", () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.com/");
    expect(resolveWebVitalEndpoint()).toBe(
      "https://api.example.com/metrics/web-vitals",
    );
  });

  it("用 fetch keepalive 上报 JSON，不依赖认证", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null));
    vi.stubGlobal("fetch", fetchMock);

    reportWebVital(payload);

    expect(fetchMock).toHaveBeenCalledWith("/api/metrics/web-vitals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "same-origin",
      keepalive: true,
    });
  });

  it("网络失败与同步异常都静默忽略", async () => {
    const rejecting = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", rejecting);
    expect(() => reportWebVital(payload)).not.toThrow();
    await Promise.resolve();

    const throwing = vi.fn(() => {
      throw new Error("invalid url");
    });
    vi.stubGlobal("fetch", throwing);
    expect(() => reportWebVital(payload)).not.toThrow();
  });

  it("环境不支持 fetch 时直接跳过", () => {
    vi.stubGlobal("fetch", undefined);
    expect(() => reportWebVital(payload)).not.toThrow();
  });
});
