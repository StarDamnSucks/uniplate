/**
 * @file 权限守卫组件测试
 *
 * 覆盖：
 * - 有权限时渲染子节点
 * - 无权限时渲染 fallback
 * - 未挂载 AuthProvider 时默认无权限
 * - anyOf 任一权限命中即可
 * - RequirePermission 页面级 403 提示
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { createAuthStore } from "@/stores/auth/auth-store";
import { renderWithProviders } from "@test/utils";
import { PermissionGate, RequirePermission } from "../permission-gate";

function createStore(permissions: string[]) {
  return createAuthStore({
    accessToken: "token",
    permissions,
    isReady: true,
  });
}

describe("PermissionGate", () => {
  it("有权限时应渲染子节点", () => {
    renderWithProviders(
      <PermissionGate permission="system:user:add">
        <button>新建用户</button>
      </PermissionGate>,
      { authStore: createStore(["system:user:add"]) },
    );

    expect(screen.getByText("新建用户")).toBeInTheDocument();
  });

  it("无权限时应渲染 fallback", () => {
    renderWithProviders(
      <PermissionGate
        permission="system:user:add"
        fallback={<span>无权限</span>}
      >
        <button>新建用户</button>
      </PermissionGate>,
      { authStore: createStore(["system:user:list"]) },
    );

    expect(screen.queryByText("新建用户")).not.toBeInTheDocument();
    expect(screen.getByText("无权限")).toBeInTheDocument();
  });

  it("anyOf 任一权限命中即放行", () => {
    renderWithProviders(
      <PermissionGate anyOf={["system:user:edit", "system:user:remove"]}>
        <button>操作</button>
      </PermissionGate>,
      { authStore: createStore(["system:user:remove"]) },
    );

    expect(screen.getByText("操作")).toBeInTheDocument();
  });

  it("未挂载 AuthProvider 时默认不渲染", () => {
    render(
      <MemoryRouter>
        <PermissionGate permission="system:user:add">
          <button>新建用户</button>
        </PermissionGate>
      </MemoryRouter>,
    );

    expect(screen.queryByText("新建用户")).not.toBeInTheDocument();
  });
});

describe("RequirePermission", () => {
  it("无权限时应展示 403 提示", () => {
    renderWithProviders(
      <RequirePermission permission="system:user:list">
        <div>用户管理页面</div>
      </RequirePermission>,
      { authStore: createStore([]) },
    );

    expect(screen.queryByText("用户管理页面")).not.toBeInTheDocument();
    expect(screen.getByText("无权访问")).toBeInTheDocument();
  });

  it("有权限时应渲染页面内容", () => {
    renderWithProviders(
      <RequirePermission permission="system:user:list">
        <div>用户管理页面</div>
      </RequirePermission>,
      { authStore: createStore(["system:user:list"]) },
    );

    expect(screen.getByText("用户管理页面")).toBeInTheDocument();
  });

  it("403 提示中的返回首页应使用 SPA 路由", () => {
    renderWithProviders(
      <RequirePermission permission="system:user:list">
        <div>用户管理页面</div>
      </RequirePermission>,
      { authStore: createStore([]) },
    );

    expect(screen.getByRole("link", { name: "返回首页" })).toHaveAttribute(
      "href",
      "/dashboard/default",
    );
  });
});
