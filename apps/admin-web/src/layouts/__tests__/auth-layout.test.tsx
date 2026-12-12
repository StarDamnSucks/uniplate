import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";

import { AuthLayout } from "../auth-layout";

function renderLayout() {
  render(
    <PreferencesStoreProvider themeMode="light">
      <MemoryRouter initialEntries={["/auth/login"]}>
        <Routes>
          <Route element={<AuthLayout />}>
            <Route path="/auth/login" element={<div>登录内容</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </PreferencesStoreProvider>,
  );
}

describe("AuthLayout", () => {
  it("应渲染子路由并支持主题切换", async () => {
    renderLayout();

    expect(screen.getByText("登录内容")).toBeInTheDocument();
    expect(document.title).toBe("登录 · Uniplate");

    const toggle = screen.getByRole("button", {
      name: "当前主题：浅色。点击切换",
    });
    await userEvent.click(toggle);

    expect(
      screen.getByRole("button", { name: "当前主题：深色。点击切换" }),
    ).toBeInTheDocument();
  });
});
