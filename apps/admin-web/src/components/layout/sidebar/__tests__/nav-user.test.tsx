/**
 * @file 侧栏用户菜单测试
 *
 * 覆盖登出成功/失败时的提示语义，避免服务端登出失败却提示成功。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import { SidebarProvider } from "@/components/ui/sidebar";
import { logout } from "@/services/auth";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";
import { mockCurrentUser } from "@test/utils";

import { NavUser } from "../nav-user";

vi.mock("@/services/auth", () => ({
  logout: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockLogout = vi.mocked(logout);

function renderNavUser() {
  const store = createAuthStore({
    accessToken: "token",
    user: {
      ...mockCurrentUser(),
      id: "1",
      username: "admin",
      nickname: "管理员",
      roles: ["admin"],
      permissions: ["*:*:*"],
    },
    permissions: ["*:*:*"],
    isReady: true,
  });

  render(
    <AuthStoreContext.Provider value={store}>
      <SidebarProvider>
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route
              path="/"
              element={<NavUser user={{ nickname: "管理员" }} />}
            />
            <Route path="/auth/login" element={<div>登录页</div>} />
          </Routes>
        </MemoryRouter>
      </SidebarProvider>
    </AuthStoreContext.Provider>,
  );

  return store;
}

describe("NavUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("服务端登出失败时不应提示成功，并清除 csrf cookie", async () => {
    mockLogout.mockRejectedValue(new Error("network"));
    document.cookie = "csrf_token=stale; path=/";
    const store = renderNavUser();

    await userEvent.click(screen.getByRole("button", { name: /管理员/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalledWith("已退出登录");
    expect(store.getState().accessToken).toBeNull();
    expect(document.cookie).not.toContain("csrf_token=");
    expect(await screen.findByText("登录页")).toBeInTheDocument();
  });

  it("服务端登出成功后提示成功", async () => {
    mockLogout.mockResolvedValue({ success: true });
    renderNavUser();

    await userEvent.click(screen.getByRole("button", { name: /管理员/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("已退出登录"),
    );
  });
});
