import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getMenuTree, type SysMenu } from "@/services/menu";
import { MenusProvider, useMenus } from "@/hooks/use-menus";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";

import { RouteTitle } from "../route-title";

vi.mock("@/services/menu", () => ({
  getMenuTree: vi.fn(),
}));

const mockGetMenuTree = vi.mocked(getMenuTree);

/** 菜单加载完成后再挂载 RouteTitle，确保使用最终元数据 */
function WhenLoaded({ children }: { children: React.ReactNode }) {
  const { groups, isLoading } = useMenus();
  const ready = !isLoading && groups.length > 1;
  return ready ? (
    <>
      <span data-testid="menus-loaded" />
      {children}
    </>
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

describe("RouteTitle", () => {
  beforeEach(() => {
    mockGetMenuTree.mockReset();
    document.title = "";
  });

  // document.title 是全局副作用：RouteTitle 的 effect 会在卸载/重渲染时写它，
  // 同文件或其它文件的用例可能交叉覆盖。这里显式卸载并复位，
  // 避免偶发失败（单独跑稳定、全量跑偶发）。
  afterEach(() => {
    cleanup();
    document.title = "";
  });

  it("后端菜单改名后应覆盖静态兜底标题", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "20",
        menuName: "账号管理",
        path: "/system/users",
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
              <RouteTitle />
            </WhenLoaded>
          </MenusProvider>
        </MemoryRouter>
      </AuthStoreContext.Provider>,
    );

    await screen.findByTestId("menus-loaded");
    // 菜单加载完成后的重渲染发生在 act 之外，RouteTitle 的 effect 可能还没跑；
    // 断言必须等副作用落地，否则在慢机器上会读到空标题
    await waitFor(() => {
      expect(document.title).toBe("账号管理 · Uniplate");
    });
  });

  it("应使用后端菜单标题更新 document.title", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "10",
        menuName: "自定义页面",
        path: "/system/custom",
      }),
    ]);

    const store = createAuthStore({
      accessToken: "test-token",
      isReady: true,
      permissions: ["*:*:*"],
    });

    render(
      <AuthStoreContext.Provider value={store}>
        <MemoryRouter initialEntries={["/system/custom"]}>
          <MenusProvider>
            <WhenLoaded>
              <RouteTitle />
            </WhenLoaded>
          </MenusProvider>
        </MemoryRouter>
      </AuthStoreContext.Provider>,
    );

    await screen.findByTestId("menus-loaded");
    await waitFor(() => {
      expect(document.title).toBe("自定义页面 · Uniplate");
    });
  });
});
