/**
 * @file useSessionRefresh 测试
 *
 * 回归：刷新当前用户权限失败时曾完全吞掉错误，侧栏菜单已更新、
 * 按钮级权限却仍是旧集合，最长持续到用户手动刷新页面。
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getCurrentUser } from "@/services/auth";
import { useSessionRefresh } from "../use-session-refresh";
import { mockCurrentUser } from "@test/utils";

const refreshMenus = vi.fn();
const setUserIfCurrent = vi.fn();
const toastError = vi.fn();

vi.mock("@/hooks/use-menus", () => ({
  useMenusOptional: () => ({ refreshMenus }),
}));

vi.mock("@/services/auth", () => ({
  getCurrentUser: vi.fn(),
}));

vi.mock("@/stores/auth/auth-provider", () => ({
  useAuthStore: (
    selector: (state: {
      setUserIfCurrent: unknown;
      sessionEpoch: number;
    }) => unknown,
  ) => selector({ setUserIfCurrent, sessionEpoch: 3 }),
}));

vi.mock("sonner", () => ({
  toast: { error: (message: string) => toastError(message) },
}));

const mockGetCurrentUser = vi.mocked(getCurrentUser);

describe("useSessionRefresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("应同时刷新菜单与当前用户权限", async () => {
    mockGetCurrentUser.mockResolvedValue({
      ...mockCurrentUser(),
      id: "1",
      username: "admin",
      nickname: "管理员",
      isAdmin: true,
      roles: [],
      permissions: [],
    });

    const { result } = renderHook(() => useSessionRefresh());
    result.current();

    expect(refreshMenus).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(setUserIfCurrent).toHaveBeenCalledWith(3, expect.any(Object)),
    );
  });

  it("权限重拉失败时应记录并提示，而不是静默吞掉", async () => {
    mockGetCurrentUser.mockRejectedValue(new Error("500"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { result } = renderHook(() => useSessionRefresh());
    result.current();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "权限信息刷新失败，请刷新页面以同步权限",
      ),
    );
    expect(setUserIfCurrent).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("refreshUser=false 时只刷新菜单", () => {
    const { result } = renderHook(() => useSessionRefresh());
    result.current({ refreshUser: false });

    expect(refreshMenus).toHaveBeenCalledTimes(1);
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
  });
});
