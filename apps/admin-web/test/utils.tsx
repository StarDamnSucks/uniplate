import type { ReactNode } from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { type StoreApi } from "zustand";
import { createAuthStore, type AuthStore } from "@/stores/auth/auth-store";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import type { CurrentUserResponse, LoginResponse } from "@/types/api";

/**
 * 构造完整的当前用户响应，避免每个测试手写全部必填字段。
 *
 * 字段与后端 CurrentUserResponseDto 对齐，测试只需覆盖关心的部分。
 */
export function mockCurrentUser(
  overrides: Partial<CurrentUserResponse> = {},
): CurrentUserResponse {
  return {
    id: "1",
    username: "admin",
    nickname: "管理员",
    isAdmin: true,
    email: "admin@example.com",
    avatar: "",
    roles: ["admin"],
    roleNames: ["管理员"],
    permissions: ["*:*:*"],
    mustChangePassword: false,
    ...overrides,
  };
}

/** 构造完整的登录/刷新响应 */
export function mockLoginResponse(
  overrides: Partial<LoginResponse> = {},
): LoginResponse {
  return {
    accessToken: "test-token",
    csrfToken: "test-csrf-token",
    mustChangePassword: false,
    ...overrides,
  };
}

interface CustomRenderOptions extends Omit<RenderOptions, "wrapper"> {
  authStore?: StoreApi<AuthStore>;
}

export function renderWithProviders(
  ui: ReactNode,
  options: CustomRenderOptions = {},
) {
  const { authStore, ...renderOptions } = options;

  const store =
    authStore ??
    createAuthStore({
      accessToken: "test-token",
      user: mockCurrentUser(),
      permissions: ["*:*:*"],
      isReady: true,
    });

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <BrowserRouter>
        <AuthStoreContext.Provider value={store}>
          {children}
        </AuthStoreContext.Provider>
      </BrowserRouter>
    );
  }

  return { store, ...render(ui, { wrapper: Wrapper, ...renderOptions }) };
}
