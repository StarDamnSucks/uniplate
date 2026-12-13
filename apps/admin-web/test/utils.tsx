import type { ReactNode } from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { type StoreApi } from "zustand";
import { createAuthStore, type AuthStore } from "@/stores/auth/auth-store";
import { AuthStoreContext } from "@/stores/auth/auth-provider";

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
      user: {
        id: "1",
        username: "admin",
        nickname: "管理员",
        isAdmin: true,
        roles: ["admin"],
        permissions: ["*:*:*"],
      },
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
