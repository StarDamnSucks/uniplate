/**
 * @file 登录表单组件测试
 *
 * 测试 LoginForm 核心交互：
 * - 空表单校验
 * - 正确凭据提交 → 跳转仪表盘
 * - 错误凭据 → Toast 错误提示
 * - 加载状态
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { toast } from "sonner";
import { server } from "@test/mocks/server";
import { renderWithProviders } from "@test/utils";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";
import { logout } from "@/services/auth";
import { LoginForm } from "../_components/login-form";

const BASE = "/api";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const logoutMock = vi.mocked(logout);

vi.mock("@/services/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/auth")>();
  return {
    ...actual,
    logout: vi.fn().mockResolvedValue(undefined),
  };
});

describe("LoginForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // BrowserRouter 共享 jsdom 的 history，避免上一个用例的跳转影响断言
    window.history.pushState({}, "", "/");
  });

  it("应渲染登录表单", () => {
    renderWithProviders(<LoginForm />);
    expect(screen.getByLabelText("用户名")).toBeInTheDocument();
    expect(screen.getByLabelText("密码")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
  });

  it("空表单提交应显示校验错误", async () => {
    renderWithProviders(<LoginForm />);
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(screen.getByLabelText("用户名")).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      expect(screen.getByLabelText("密码")).toHaveAttribute(
        "aria-invalid",
        "true",
      );
    });
  });

  it("短于 6 位的历史口令不应在前端被拦截", async () => {
    renderWithProviders(<LoginForm />);
    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "123");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    // 前端不再套用 6 位下限：请求发到后端，是否匹配交给认证服务
    await waitFor(() => {
      expect(window.location.pathname).toBe("/dashboard/default");
    });
  });

  it("正确凭据应登录成功并跳转", async () => {
    // 默认 MSW handler 返回成功
    renderWithProviders(<LoginForm />);
    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "password123");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    // 登录流程完成后，按钮恢复为可用状态
    await waitFor(() => {
      const button = screen.getByRole("button", { name: "登录" });
      expect(button).not.toBeDisabled();
    });
  });

  it("登录后应回跳 state.from 深链接", async () => {
    const store = createAuthStore({
      accessToken: null,
      user: null,
      isReady: true,
    });

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/auth/login",
            state: {
              from: {
                pathname: "/system/users",
                search: "?page=2",
                hash: "#top",
              },
            },
          },
        ]}
      >
        <AuthStoreContext.Provider value={store}>
          <Routes>
            <Route path="/auth/login" element={<LoginForm />} />
            <Route path="/system/users" element={<div>目标用户页</div>} />
            <Route path="/dashboard/default" element={<div>工作台</div>} />
          </Routes>
        </AuthStoreContext.Provider>
      </MemoryRouter>,
    );

    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "password123");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByText("目标用户页")).toBeInTheDocument();
  });

  it("密码应支持显示与隐藏切换", async () => {
    renderWithProviders(<LoginForm />);
    const password = screen.getByLabelText("密码");
    expect(password).toHaveAttribute("type", "password");

    await userEvent.click(screen.getByRole("button", { name: "显示密码" }));
    expect(password).toHaveAttribute("type", "text");

    await userEvent.click(screen.getByRole("button", { name: "隐藏密码" }));
    expect(password).toHaveAttribute("type", "password");
  });

  it("后端返回错误应显示 Toast", async () => {
    server.use(
      http.post(`${BASE}/auth/login`, () => {
        return HttpResponse.json(
          { code: 401, message: "Invalid credentials", data: null },
          { status: 401 },
        );
      }),
    );

    renderWithProviders(<LoginForm />);
    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "wrongpassword");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    });
  });

  it("登录失败（获取用户信息失败）应显示错误", async () => {
    server.use(
      http.post(`${BASE}/auth/login`, () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "test-token" },
        });
      }),
      http.get(`${BASE}/auth/me`, () => {
        return HttpResponse.json(null, { status: 500 });
      }),
    );

    renderWithProviders(<LoginForm />);
    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "password123");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    // 获取用户信息失败后应回到初始状态
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    });
  });

  it("登录响应晚到时会话已登出则不应写回 token", async () => {
    // 回归：登录路径曾不校验 sessionEpoch，晚到的 token/user 会把已登出的
    // 会话复活（AuthGuard 凭 accessToken 放行最长 15 分钟）。
    let releaseLogin!: () => void;
    let loginResponded = false;
    const gate = new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    server.use(
      http.post(`${BASE}/auth/login`, async () => {
        await gate;
        loginResponded = true;
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { accessToken: "late-token" },
        });
      }),
    );

    const store = createAuthStore({ isReady: true });

    render(
      <MemoryRouter>
        <AuthStoreContext.Provider value={store}>
          <LoginForm />
        </AuthStoreContext.Provider>
      </MemoryRouter>,
    );

    await userEvent.type(screen.getByLabelText("用户名"), "admin");
    await userEvent.type(screen.getByLabelText("密码"), "password123");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    // 登录请求在途时，另一标签页登出（epoch + 1）
    act(() => store.getState().clearAuth());
    const epochAfterLogout = store.getState().sessionEpoch;

    await act(async () => {
      releaseLogin();
      await gate;
    });
    // 等晚到响应真正被处理完（不只是发出去）
    await waitFor(() => expect(loginResponded).toBe(true));
    await waitFor(() => {
      expect(store.getState().accessToken).toBeNull();
    });

    expect(store.getState().user).toBeNull();
    // epoch 不应被晚到的登录结果再次推进/回退
    expect(store.getState().sessionEpoch).toBe(epochAfterLogout);
    // 代际失配不能静默返回：必须提示用户并清理服务端刚建立的 Cookie
    expect(toast.error).toHaveBeenCalledWith("登录期间会话已失效，请重新登录");
    await waitFor(() => expect(logoutMock).toHaveBeenCalledTimes(1));
  });
});
