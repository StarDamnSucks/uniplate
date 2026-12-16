/**
 * @file 工作台首页测试
 *
 * 验证首页“当前账号”角色展示使用角色名称，而非 roleKey。
 */

import { screen } from "@testing-library/react";

import { http, HttpResponse } from "msw";

import { createAuthStore } from "@/stores/auth/auth-store";
import { mockCurrentUser, renderWithProviders } from "@test/utils";
import { server } from "@test/mocks/server";
import Page from "../page";

function createStore(roleNames?: string[], permissions = ["*:*:*"]) {
  return createAuthStore({
    accessToken: "token",
    user: {
      ...mockCurrentUser(),
      id: "1",
      username: "tester",
      nickname: "测试用户",
      roles: ["admin"],
      roleNames: roleNames ?? [],
      permissions,
    },
    permissions,
    isReady: true,
  });
}

describe("工作台首页", () => {
  it("应展示角色名称而不是 roleKey", () => {
    renderWithProviders(<Page />, {
      authStore: createStore(["超级管理员"]),
    });

    expect(screen.getByText("超级管理员")).toBeInTheDocument();
    expect(screen.queryByText("admin")).not.toBeInTheDocument();
  });

  it("接口未返回 roleNames 时应回退到 roleKey", () => {
    renderWithProviders(<Page />, { authStore: createStore() });

    expect(screen.getByText("admin")).toBeInTheDocument();
  });

  it("应展示最近登录和最近操作的真实数据", async () => {
    renderWithProviders(<Page />, { authStore: createStore() });

    expect(await screen.findByText("最近登录")).toBeInTheDocument();
    expect(screen.getByText("最近操作")).toBeInTheDocument();
    expect(await screen.findByText(/192\.168\.1\.1/)).toBeInTheDocument();
    expect(await screen.findByText("新增")).toBeInTheDocument();
  });

  it("无日志权限时不请求并显示无权限查看", () => {
    renderWithProviders(<Page />, {
      authStore: createStore(undefined, ["system:user:list"]),
    });

    expect(screen.getAllByText("无权限查看")).toHaveLength(2);
    expect(screen.getByText("最近登录")).toBeInTheDocument();
    expect(screen.getByText("最近操作")).toBeInTheDocument();
  });

  it("日志加载失败时应显示重试", async () => {
    server.use(
      http.get("/api/sys-logs/logins", () =>
        HttpResponse.json(
          { code: 500, message: "failed", data: null },
          { status: 500 },
        ),
      ),
    );
    renderWithProviders(<Page />, { authStore: createStore() });

    expect(await screen.findByText("加载失败，请重试")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});
