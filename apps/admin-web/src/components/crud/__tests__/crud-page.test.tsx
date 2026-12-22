/**
 * @file CrudPage 页面标题测试
 *
 * 标题必须来自当前路由元数据，而不是表格手写 prop。
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { getMenuTree, type SysMenu } from "@/services/menu";
import { MenusProvider, useMenus } from "@/hooks/use-menus";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";

import { CrudPage } from "../crud-page";

vi.mock("@/services/menu", () => ({
  getMenuTree: vi.fn(),
}));

const mockGetMenuTree = vi.mocked(getMenuTree);

/** 菜单加载完成后再挂载被测组件，避免只测到静态兜底 */
function WhenLoaded({ children }: { children: React.ReactNode }) {
  const { groups, isLoading } = useMenus();
  return !isLoading && groups.length > 0 ? (
    <span data-testid="menus-loaded">{children}</span>
  ) : null;
}

function menu(partial: Partial<SysMenu>): SysMenu {
  return {
    menuId: "1",
    menuName: "",
    menuType: 1,
    metaInfo: "{}",
    parentId: "0",
    status: 1,
    orderNum: 1,
    createTime: "",
    updateTime: "",
    ...partial,
  };
}

describe("CrudPage 标题", () => {
  it("按当前路由从静态兜底元数据取标题", () => {
    render(
      <MemoryRouter initialEntries={["/system/users"]}>
        <CrudPage description="管理系统用户">内容</CrudPage>
      </MemoryRouter>,
    );

    expect(screen.getByText("用户管理")).toBeInTheDocument();
    expect(screen.getByText("管理系统用户")).toBeInTheDocument();
  });

  it("后端菜单改名后页面标题应同步更新", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "20",
        menuName: "账号管理",
        path: "/system/users",
        permission: "system:user:list",
      }),
    ]);
    const store = createAuthStore({
      accessToken: "test-token",
      isReady: true,
      permissions: ["*:*:*"],
    });

    render(
      <AuthStoreContext.Provider value={store}>
        <MemoryRouter initialEntries={["/system/users"]}>
          <MenusProvider>
            <WhenLoaded>
              <CrudPage description="管理系统用户">内容</CrudPage>
            </WhenLoaded>
          </MenusProvider>
        </MemoryRouter>
      </AuthStoreContext.Provider>,
    );

    expect(await screen.findByText("账号管理")).toBeInTheDocument();
    expect(screen.queryByText("用户管理")).not.toBeInTheDocument();
  });

  it("尾斜杠路由也应命中同一标题", () => {
    render(
      <MemoryRouter initialEntries={["/system/users/"]}>
        <CrudPage description="管理系统用户">内容</CrudPage>
      </MemoryRouter>,
    );

    expect(screen.getByText("用户管理")).toBeInTheDocument();
  });

  it("未知路由回退到通用标题", () => {
    render(
      <MemoryRouter initialEntries={["/unknown"]}>
        <CrudPage description="描述">内容</CrudPage>
      </MemoryRouter>,
    );

    expect(screen.getByText("管理系统")).toBeInTheDocument();
  });
});
