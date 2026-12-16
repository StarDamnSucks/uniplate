/**
 * @file 认证守卫组件测试
 *
 * 测试 AuthGuard 三种状态：
 * - 已登录：渲染子组件
 * - 未登录：重定向到登录页
 * - 加载中：显示 spinner
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import type { StoreApi } from "zustand";
import { mockCurrentUser } from "@test/utils";
import type { AuthStore } from "../../stores/auth/auth-store";
import { createAuthStore } from "../../stores/auth/auth-store";
import {
  AuthSessionRetryContext,
  AuthStoreContext,
} from "../../stores/auth/auth-provider";
import { AuthGuard } from "../auth-guard";

function LoginPage() {
  return <div>Login Page</div>;
}

function renderAuthGuard(
  store: StoreApi<AuthStore>,
  initialEntry = "/dashboard",
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthStoreContext.Provider value={store}>
        <Routes>
          <Route path="/auth/login" element={<LoginPage />} />
          <Route
            path="/auth/change-password"
            element={<div>Change Password</div>}
          />
          <Route
            path="/dashboard"
            element={
              <AuthGuard>
                <div>Protected Content</div>
              </AuthGuard>
            }
          />
        </Routes>
      </AuthStoreContext.Provider>
    </MemoryRouter>,
  );
}

describe("AuthGuard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("已登录状态应渲染子组件", () => {
    const store = createAuthStore({
      accessToken: "test-token",
      user: {
        ...mockCurrentUser(),
        id: "1",
        username: "admin",
        nickname: "管理员",
        roles: ["admin"],
        permissions: ["*:*:*"],
      },
      isReady: true,
    });

    renderAuthGuard(store);
    expect(screen.getByText("Protected Content")).toBeInTheDocument();
  });

  it("未登录状态应重定向到登录页", () => {
    const store = createAuthStore({
      accessToken: null,
      user: null,
      permissions: [],
      isReady: true,
    });

    renderAuthGuard(store);
    expect(screen.getByText("Login Page")).toBeInTheDocument();
    expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
  });

  it("需要强制改密时应重定向到改密页", () => {
    const store = createAuthStore({
      accessToken: "test-token",
      user: {
        ...mockCurrentUser(),
        id: "1",
        username: "admin",
        nickname: "管理员",
        roles: ["admin"],
        permissions: ["*:*:*"],
        mustChangePassword: true,
      },
      isReady: true,
    });

    renderAuthGuard(store);
    expect(screen.getByText("Change Password")).toBeInTheDocument();
    expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
  });

  it("运行期 clearAuth 后应立即跳转登录页", () => {
    const store = createAuthStore({
      accessToken: "test-token",
      user: {
        ...mockCurrentUser(),
        id: "1",
        username: "admin",
        nickname: "管理员",
        roles: ["admin"],
        permissions: ["*:*:*"],
      },
      isReady: true,
    });

    renderAuthGuard(store);
    expect(screen.getByText("Protected Content")).toBeInTheDocument();

    act(() => {
      store.getState().clearAuth();
    });

    expect(screen.getByText("Login Page")).toBeInTheDocument();
    expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
  });

  it("会话降级时应显示重试入口而不是受保护内容", () => {
    const store = createAuthStore({
      accessToken: "token-only",
      user: null,
      permissions: [],
      isReady: true,
      isDegraded: true,
    });

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <AuthSessionRetryContext.Provider value={async () => {}}>
          <AuthStoreContext.Provider value={store}>
            <Routes>
              <Route
                path="/dashboard"
                element={
                  <AuthGuard>
                    <div>Protected Content</div>
                  </AuthGuard>
                }
              />
            </Routes>
          </AuthStoreContext.Provider>
        </AuthSessionRetryContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByText("会话信息加载失败")).toBeInTheDocument();
    expect(screen.getByText("重新加载会话")).toBeInTheDocument();
    expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
  });

  it("加载状态应显示 spinner", () => {
    const store = createAuthStore({
      accessToken: null,
      user: null,
      permissions: [],
      isReady: false,
    });

    renderAuthGuard(store);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
  });

  it("超时后会话恢复仍应自动进入应用", () => {
    vi.useFakeTimers();
    const store = createAuthStore({
      accessToken: "test-token",
      user: {
        ...mockCurrentUser(),
        id: "1",
        username: "admin",
        nickname: "管理员",
        roles: ["admin"],
        permissions: ["*:*:*"],
      },
      isReady: false,
    });

    renderAuthGuard(store);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("会话恢复超时")).toBeInTheDocument();

    act(() => {
      store.getState().setReady();
    });

    expect(screen.getByText("Protected Content")).toBeInTheDocument();
  });
});
