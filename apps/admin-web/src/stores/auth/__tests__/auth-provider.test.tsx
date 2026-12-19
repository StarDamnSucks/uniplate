import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser, refreshToken } from "@/services/auth";
import {
  setAccessTokenGetter,
  setAccessTokenSetter,
  setClearAuthCallback,
  setNavigateCallback,
  setSessionEpochGetter,
} from "@/services/api";

import { AuthProvider, useAuthStore } from "../auth-provider";
import { itemAt } from "@test/array";
import { mockCurrentUser, mockLoginResponse } from "@test/utils";

vi.mock("@/services/auth", () => ({
  refreshToken: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  setAccessTokenGetter: vi.fn(),
  setAccessTokenSetter: vi.fn(),
  setClearAuthCallback: vi.fn(),
  setNavigateCallback: vi.fn(),
  setSessionEpochGetter: vi.fn(),
}));

const mockRefreshToken = vi.mocked(refreshToken);
const mockGetCurrentUser = vi.mocked(getCurrentUser);

const testUser = mockCurrentUser({ permissions: ["system:user:list"] });

function AuthStateProbe() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  const isReady = useAuthStore((s) => s.isReady);
  const isDegraded = useAuthStore((s) => s.isDegraded);

  return (
    <div data-testid="auth-state">
      {JSON.stringify({ accessToken, user, isReady, isDegraded })}
    </div>
  );
}

function renderProvider() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>
    </MemoryRouter>,
  );
}

function readState() {
  return JSON.parse(screen.getByTestId("auth-state").textContent ?? "{}") as {
    accessToken: string | null;
    user: typeof testUser | null;
    isReady: boolean;
    isDegraded: boolean;
  };
}

describe("AuthProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("注册 API 回调并成功恢复会话", async () => {
    mockRefreshToken.mockResolvedValue(
      mockLoginResponse({ accessToken: "new-token" }),
    );
    mockGetCurrentUser.mockResolvedValue(testUser);

    renderProvider();

    await waitFor(() => {
      expect(readState()).toMatchObject({
        accessToken: "new-token",
        user: testUser,
        isReady: true,
      });
    });

    expect(setAccessTokenGetter).toHaveBeenCalledWith(expect.any(Function));
    expect(setAccessTokenSetter).toHaveBeenCalledWith(expect.any(Function));
    expect(setClearAuthCallback).toHaveBeenCalledWith(expect.any(Function));
    expect(setNavigateCallback).toHaveBeenCalledWith(expect.any(Function));
    expect(setSessionEpochGetter).toHaveBeenCalledWith(expect.any(Function));
    expect(mockGetCurrentUser).toHaveBeenCalledTimes(1);
  });

  it("会话已清除时丢弃晚到的恢复结果", async () => {
    let resolveRefresh:
      ((value: Awaited<ReturnType<typeof refreshToken>>) => void) | undefined;
    mockRefreshToken.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    renderProvider();
    await waitFor(() => expect(mockRefreshToken).toHaveBeenCalled());

    // 模拟跨标签登出/401 清理：调用 Provider 注册到 API 的清除回调
    const clearAuth = itemAt(vi.mocked(setClearAuthCallback).mock.calls, 0)[0];
    act(() => clearAuth());

    await act(async () => {
      resolveRefresh?.(mockLoginResponse({ accessToken: "late-token" }));
    });

    await waitFor(() => {
      expect(readState()).toMatchObject({
        accessToken: null,
        user: null,
        isReady: true,
      });
    });
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
  });

  it("refresh 返回 401 时清除认证状态并标记就绪", async () => {
    mockRefreshToken.mockRejectedValue({ response: { status: 401 } });

    renderProvider();

    await waitFor(() => {
      expect(readState()).toMatchObject({
        accessToken: null,
        user: null,
        isReady: true,
        isDegraded: false,
      });
    });
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
  });

  it("refresh 返回 5xx 时应保留会话并标记降级，而不是直接登出", async () => {
    mockRefreshToken.mockRejectedValue({ response: { status: 502 } });

    renderProvider();

    await waitFor(() => {
      expect(readState()).toMatchObject({
        user: null,
        isReady: true,
        isDegraded: true,
      });
    });
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
  });

  it("两次获取用户失败时保留 token 并标记就绪", async () => {
    mockRefreshToken.mockResolvedValue(
      mockLoginResponse({ accessToken: "kept-token" }),
    );
    mockGetCurrentUser.mockRejectedValue(new Error("network error"));

    renderProvider();

    await waitFor(
      () => {
        expect(readState()).toMatchObject({
          accessToken: "kept-token",
          user: null,
          isReady: true,
          isDegraded: true,
        });
      },
      { timeout: 4_000 },
    );
    expect(mockGetCurrentUser).toHaveBeenCalledTimes(2);
  });

  it("首次获取用户失败后重试成功", async () => {
    mockRefreshToken.mockResolvedValue(
      mockLoginResponse({ accessToken: "retry-token" }),
    );
    mockGetCurrentUser
      .mockRejectedValueOnce(new Error("transient error"))
      .mockResolvedValueOnce(testUser);

    renderProvider();

    await waitFor(
      () => {
        expect(readState()).toMatchObject({
          accessToken: "retry-token",
          user: testUser,
          isReady: true,
          isDegraded: false,
        });
      },
      { timeout: 4_000 },
    );
    expect(mockGetCurrentUser).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403])(
    "/auth/me 返回 %s 时不应重试，直接清除会话",
    async (status) => {
      // 回归：401/403 曾被当作可重试错误 → 降级 → 再 refresh → 单会话策略下
      // 反复轮换 RT，把其它标签页踢下线。
      mockRefreshToken.mockResolvedValue(
        mockLoginResponse({ accessToken: "token" }),
      );
      mockGetCurrentUser.mockRejectedValue({ response: { status } });

      renderProvider();

      await waitFor(() => {
        expect(readState()).toMatchObject({
          accessToken: null,
          user: null,
          isReady: true,
          isDegraded: false,
        });
      });
      expect(mockGetCurrentUser).toHaveBeenCalledTimes(1);
    },
  );

  it("在 Provider 外使用 useAuthStore 应抛错", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(() => render(<AuthStateProbe />)).toThrow("Missing AuthProvider");
  });
});
