import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { App } from "../app";

vi.mock("@/services/auth", () => ({
  // 未登录会话：refresh 返回 401，登录页应正常渲染
  refreshToken: vi.fn().mockRejectedValue(
    Object.assign(new Error("Unauthorized"), {
      response: { status: 401 },
    }),
  ),
  getCurrentUser: vi.fn().mockResolvedValue({
    id: "1",
    username: "admin",
    nickname: "管理员",
    roles: ["admin"],
    permissions: ["*:*:*"],
  }),
  login: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
}));

describe("App", () => {
  it("应挂载 Provider 链并加载登录路由", async () => {
    render(
      <MemoryRouter initialEntries={["/auth/login"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText("用户名")).toBeInTheDocument();
  });
});
