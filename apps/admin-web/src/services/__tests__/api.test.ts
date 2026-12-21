import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { AxiosResponse } from "axios";
import { delay, http, HttpResponse } from "msw";

import { server } from "@test/mocks/server";

import api, {
  setAccessTokenGetter,
  setAccessTokenSetter,
  setCachedCsrfToken,
  setClearAuthCallback,
  setNavigateCallback,
  setSessionEpochGetter,
  unwrap,
} from "../api";

describe("api utilities", () => {
  describe("unwrap", () => {
    it("应从 AxiosResponse 中提取 data 字段", () => {
      const response = {
        data: { id: 1, name: "test" },
        status: 200,
        statusText: "OK",
        headers: {},
        config: {},
      } as AxiosResponse;
      expect(unwrap(response)).toEqual({ id: 1, name: "test" });
    });

    it("应正确提取数组类型的 data", () => {
      const response = {
        data: [1, 2, 3],
        status: 200,
        statusText: "OK",
        headers: {},
        config: {},
      } as AxiosResponse;
      expect(unwrap(response)).toEqual([1, 2, 3]);
    });

    it("应正确提取 null 类型的 data", () => {
      const response = {
        data: null,
        status: 200,
        statusText: "OK",
        headers: {},
        config: {},
      } as AxiosResponse;
      expect(unwrap(response)).toBeNull();
    });
  });
});

const BASE = "/api";
const PROTECTED_REQUEST = "/test-protected";
const PROTECTED_ENDPOINT = `${BASE}/test-protected`;
const REFRESH = `${BASE}/auth/refresh`;

describe("api 401 自动刷新", () => {
  let currentToken: string | null = "old-token";
  let refreshCalls = 0;
  let cleared = false;
  let navigatedTo: string | null = null;
  let sessionEpoch = 0;
  let clearAuth: () => void = () => undefined;

  beforeEach(() => {
    currentToken = "old-token";
    refreshCalls = 0;
    cleared = false;
    navigatedTo = null;
    sessionEpoch = 0;

    clearAuth = () => {
      cleared = true;
      sessionEpoch += 1;
    };
    setAccessTokenGetter(() => currentToken);
    setAccessTokenSetter((token) => {
      currentToken = token;
    });
    setSessionEpochGetter(() => sessionEpoch);
    setClearAuthCallback(clearAuth);
    setNavigateCallback((path) => {
      navigatedTo = path;
    });
    setCachedCsrfToken("csrf-token");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setAccessTokenGetter(() => null);
    setAccessTokenSetter(() => {});
    setClearAuthCallback(() => {});
    setNavigateCallback(() => {});
    setSessionEpochGetter(() => 0);
    setCachedCsrfToken(null);
    document.cookie = "csrf_token=; Max-Age=0; path=/";
    document.cookie = "__Host-csrf_token=; Max-Age=0; path=/; Secure";
  });

  it("请求头应优先使用 Cookie 中的 CSRF Token，避免多标签页缓存过期", async () => {
    setCachedCsrfToken("stale-csrf");
    document.cookie = "csrf_token=fresh-csrf; path=/";
    let received: string | null = null;
    server.use(
      http.get(PROTECTED_ENDPOINT, ({ request }) => {
        received = request.headers.get("X-CSRF-Token");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { ok: true },
        });
      }),
    );

    await api.get(PROTECTED_REQUEST);

    expect(received).toBe("fresh-csrf");
  });

  it("请求头应优先使用 __Host- 前缀的 CSRF Cookie（生产 HTTPS）", async () => {
    document.cookie = "csrf_token=legacy-csrf; path=/";
    // jsdom 在 http 下也按前缀规则要求 Secure 属性，浏览器里该 Cookie 本就只在 HTTPS 存在
    document.cookie = "__Host-csrf_token=host-csrf; path=/; Secure";
    let received: string | null = null;
    server.use(
      http.get(PROTECTED_ENDPOINT, ({ request }) => {
        received = request.headers.get("X-CSRF-Token");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { ok: true },
        });
      }),
    );

    await api.get(PROTECTED_REQUEST);

    expect(received).toBe("host-csrf");
  });

  function useProtectedHandler() {
    server.use(
      http.get(PROTECTED_ENDPOINT, ({ request }) => {
        if (request.headers.get("Authorization") === "Bearer new-token") {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { ok: true },
          });
        }
        return HttpResponse.json(
          { code: 401, message: "unauthorized", data: null },
          { status: 401 },
        );
      }),
    );
  }

  it("并发 401 只刷新一次并重放全部请求", async () => {
    useProtectedHandler();
    server.use(
      http.post(REFRESH, async () => {
        refreshCalls += 1;
        await delay(20);
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "new-token", csrfToken: "new-csrf" },
        });
      }),
    );

    const [first, second] = await Promise.all([
      api.get(PROTECTED_REQUEST),
      api.get(PROTECTED_REQUEST),
    ]);

    expect(first.data).toEqual({ ok: true });
    expect(second.data).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(currentToken).toBe("new-token");
    expect(cleared).toBe(false);
  });

  it("POST 收到 401 后只刷新不重放，避免重复副作用", async () => {
    let postCalls = 0;
    server.use(
      http.post(PROTECTED_ENDPOINT, () => {
        postCalls += 1;
        return HttpResponse.json(
          { code: 401, message: "unauthorized", data: null },
          { status: 401 },
        );
      }),
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "new-token", csrfToken: "new-csrf" },
        });
      }),
    );

    await expect(
      api.post(PROTECTED_REQUEST, { name: "demo" }),
    ).rejects.toMatchObject({ response: { status: 401 } });

    // 非幂等请求不得重放；但刷新仍应完成，让用户的下一次操作可用
    expect(postCalls).toBe(1);
    expect(refreshCalls).toBe(1);
    expect(currentToken).toBe("new-token");
  });

  it("带 Idempotency-Key 的 POST 收到 401 后应刷新并复用同一 key 重放", async () => {
    const receivedKeys: Array<string | null> = [];
    let postCalls = 0;
    server.use(
      http.post(PROTECTED_ENDPOINT, ({ request }) => {
        postCalls += 1;
        receivedKeys.push(request.headers.get("Idempotency-Key"));
        if (request.headers.get("Authorization") === "Bearer new-token") {
          return HttpResponse.json({
            code: 0,
            message: "ok",
            data: { created: true },
          });
        }
        return HttpResponse.json(
          { code: 401, message: "unauthorized", data: null },
          { status: 401 },
        );
      }),
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "new-token", csrfToken: "new-csrf" },
        });
      }),
    );

    const response = await api.post(
      PROTECTED_REQUEST,
      { name: "demo" },
      { headers: { "Idempotency-Key": "idem-replay-1" } },
    );

    expect(response.data).toEqual({ created: true });
    expect(postCalls).toBe(2);
    expect(receivedKeys).toEqual(["idem-replay-1", "idem-replay-1"]);
    expect(refreshCalls).toBe(1);
    expect(cleared).toBe(false);
  });

  it("Idempotency-Key 为空的 POST 仍不得在 401 刷新后重放", async () => {
    let postCalls = 0;
    server.use(
      http.post(PROTECTED_ENDPOINT, () => {
        postCalls += 1;
        return HttpResponse.json(
          { code: 401, message: "unauthorized", data: null },
          { status: 401 },
        );
      }),
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "new-token", csrfToken: "new-csrf" },
        });
      }),
    );

    await expect(
      api.post(
        PROTECTED_REQUEST,
        { name: "demo" },
        { headers: { "Idempotency-Key": "" } },
      ),
    ).rejects.toMatchObject({ response: { status: 401 } });

    expect(postCalls).toBe(1);
    expect(refreshCalls).toBe(1);
  });

  it("token 为空时应移除旧 Authorization 头（重放不携带过期 AT）", async () => {
    currentToken = null;
    let received: string | null = "unset";
    server.use(
      http.get(PROTECTED_ENDPOINT, ({ request }) => {
        received = request.headers.get("Authorization");
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { ok: true },
        });
      }),
    );

    // 模拟 401 重放：复用原 config，其中仍带着上一个 token 的 Authorization
    await api.get(PROTECTED_REQUEST, {
      headers: { Authorization: "Bearer stale-token" },
    });

    expect(received).toBeNull();
  });

  it("刷新失败时清除认证并跳转登录页", async () => {
    // 本用例验证的是「无跨标签锁」的降级路径：storage 不可用时 401 会延迟重试一次。
    // 不能依赖 jsdom「没有 localStorage」这个假设——jsdom 29 提供了可用的
    // localStorage，不显式 stub 会走租约锁分支、只刷新 1 次。
    vi.stubGlobal("localStorage", undefined);
    useProtectedHandler();
    server.use(
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json(
          { code: 401, message: "refresh expired", data: null },
          { status: 401 },
        );
      }),
    );

    await expect(api.get(PROTECTED_REQUEST)).rejects.toBeTruthy();

    // 无跨标签锁（测试环境无 localStorage）时，401 会延迟重试一次再判定失效
    expect(refreshCalls).toBe(2);
    expect(cleared).toBe(true);
    expect(navigatedTo).toBe("/auth/login");
  });

  it("刷新返回 5xx 时应保留认证状态，不跳转登录页", async () => {
    useProtectedHandler();
    server.use(
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json(
          { code: 502, message: "bad gateway", data: null },
          { status: 502 },
        );
      }),
    );

    await expect(api.get(PROTECTED_REQUEST)).rejects.toBeTruthy();

    expect(refreshCalls).toBe(1);
    expect(cleared).toBe(false);
    expect(navigatedTo).toBeNull();
    expect(currentToken).toBe("old-token");
  });

  it("刷新期间会话被清除时应丢弃晚到的 token", async () => {
    useProtectedHandler();
    let markRefreshStarted: (() => void) | undefined;
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    server.use(
      http.post(REFRESH, async () => {
        refreshCalls += 1;
        markRefreshStarted?.();
        await delay(50);
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "late-token", csrfToken: "new-csrf" },
        });
      }),
    );

    const requestPromise = api.get(PROTECTED_REQUEST);
    await refreshStarted;
    clearAuth();

    await expect(requestPromise).rejects.toBeTruthy();
    // 晚到的 token 不得写回已清除的会话
    expect(currentToken).toBe("old-token");
    expect(cleared).toBe(true);
  });

  it("刷新锁超时后的重试成功时应重放队列中的并发请求", async () => {
    useProtectedHandler();
    let lockCalls = 0;
    vi.stubGlobal("navigator", {
      locks: {
        request: async (
          _name: string,
          _options: unknown,
          fn: () => Promise<unknown>,
        ) => {
          lockCalls += 1;
          if (lockCalls === 1) {
            throw new DOMException("refresh lock timeout", "AbortError");
          }
          return fn();
        },
      },
    });
    server.use(
      http.post(REFRESH, async () => {
        refreshCalls += 1;
        await delay(50);
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "new-token", csrfToken: "new-csrf" },
        });
      }),
    );

    const [first, second] = await Promise.all([
      api.get(PROTECTED_REQUEST),
      api.get(PROTECTED_REQUEST),
    ]);

    expect(first.data).toEqual({ ok: true });
    expect(second.data).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(cleared).toBe(false);
  });

  it("刷新锁超时后的重试遇到 401 应清除认证并跳转登录页", async () => {
    useProtectedHandler();
    let lockCalls = 0;
    vi.stubGlobal("navigator", {
      locks: {
        request: async (
          _name: string,
          _options: unknown,
          fn: () => Promise<unknown>,
        ) => {
          lockCalls += 1;
          if (lockCalls === 1) {
            throw new DOMException("refresh lock timeout", "AbortError");
          }
          return fn();
        },
      },
    });
    server.use(
      http.post(REFRESH, () => {
        refreshCalls += 1;
        return HttpResponse.json(
          { code: 401, message: "session expired", data: null },
          { status: 401 },
        );
      }),
    );

    await expect(api.get(PROTECTED_REQUEST)).rejects.toBeTruthy();

    expect(lockCalls).toBe(2);
    expect(cleared).toBe(true);
    expect(navigatedTo).toBe("/auth/login");
  });

  it("二次刷新遇到 session-cleared 时应清会话而不是谎报「繁忙」", async () => {
    useProtectedHandler();
    let lockCalls = 0;
    vi.stubGlobal("navigator", {
      locks: {
        request: async (
          _name: string,
          _options: unknown,
          fn: () => Promise<unknown>,
        ) => {
          lockCalls += 1;
          // 第一次等锁超时；第二次刷新前会话已被别的标签页登出（epoch 前进）
          if (lockCalls === 1) {
            throw new DOMException("refresh lock timeout", "AbortError");
          }
          clearAuth();
          return fn();
        },
      },
    });

    await expect(api.get(PROTECTED_REQUEST)).rejects.toMatchObject({
      message: "session-cleared",
    });

    // 真实原因（另一标签页已登出）必须驱动清理与跳转，而不是「会话刷新繁忙」
    expect(cleared).toBe(true);
    expect(navigatedTo).toBe("/auth/login");
  });
});
