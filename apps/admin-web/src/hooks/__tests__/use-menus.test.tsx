/**
 * @file useMenus Hook 测试
 *
 * 覆盖菜单树加载、权限过滤、错误降级与刷新。
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StrictMode, type ReactNode } from "react";

import { itemAt } from "@test/array";
import { getMenuTree } from "@/services/menu";
import type { SysMenu } from "@/types/models";
import { MenusProvider, useMenus } from "../use-menus";

vi.mock("@/services/menu", () => ({
  getMenuTree: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  isReady: true,
  accessToken: "token" as string | null,
  permissions: ["*:*:*"] as string[],
}));

vi.mock("@/stores/auth/auth-provider", () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) =>
    selector(authState),
}));

const mockGetMenuTree = vi.mocked(getMenuTree);

function MenusWrapper({ children }: { children: ReactNode }) {
  return <MenusProvider>{children}</MenusProvider>;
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

describe("useMenus", () => {
  beforeEach(() => {
    mockGetMenuTree.mockReset();
    authState.isReady = true;
    authState.accessToken = "token";
    authState.permissions = ["*:*:*"];
  });

  it("管理员应加载完整菜单树并排除按钮", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "1",
        menuName: "系统管理",
        menuType: 0,
        children: [
          menu({
            menuId: "2",
            menuName: "用户管理",
            parentId: "1",
            permission: "system:user:list",
            path: "/system/users",
          }),
          menu({
            menuId: "3",
            menuName: "隐藏按钮",
            parentId: "1",
            menuType: 2,
          }),
        ],
      }),
      menu({ menuId: "4", menuName: "独立页面", path: "/standalone" }),
    ]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(itemAt(result.current.groups, 0).label).toBe("首页");
    expect(itemAt(result.current.groups, 1).label).toBe("系统管理");
    expect(itemAt(result.current.groups, 1).items).toHaveLength(1);
    expect(itemAt(result.current.groups, 2).label).toBe("独立页面");
  });

  it("非管理员应按权限过滤菜单", async () => {
    authState.permissions = ["system:user:list"];
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "1",
        menuName: "系统管理",
        menuType: 0,
        children: [
          menu({
            menuId: "2",
            menuName: "用户管理",
            parentId: "1",
            permission: "system:user:list",
            path: "/system/users",
          }),
          menu({
            menuId: "3",
            menuName: "角色管理",
            parentId: "1",
            permission: "system:role:list",
            path: "/system/roles",
          }),
        ],
      }),
    ]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(itemAt(result.current.groups, 1).label).toBe("系统管理");
    const items = itemAt(result.current.groups, 1).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "用户管理" });
  });

  it("超大菜单 ID 应保持字符串，不丢精度", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({
        menuId: "9007199254740993",
        menuName: "超大ID菜单",
        path: "/large-id",
      }),
    ]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(itemAt(result.current.groups, 1).id).toBe("9007199254740993");
  });

  it("无后端菜单时仅返回首页静态分组", async () => {
    mockGetMenuTree.mockResolvedValue([]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.groups).toHaveLength(1);
    expect(itemAt(result.current.groups, 0).label).toBe("首页");
  });

  it("加载失败时应记录错误并保留静态分组", async () => {
    mockGetMenuTree.mockRejectedValue(new Error("boom"));

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.error).toBeTruthy());

    expect(result.current.error?.message).toBe("boom");
    expect(result.current.groups).toHaveLength(1);
  });

  it("多个消费者应共享同一次菜单请求", async () => {
    mockGetMenuTree.mockResolvedValue([]);

    const { result } = renderHook(
      () => ({ sidebar: useMenus(), search: useMenus() }),
      { wrapper: MenusWrapper },
    );

    await waitFor(() => expect(result.current.sidebar.isLoading).toBe(false));

    expect(mockGetMenuTree).toHaveBeenCalledTimes(1);
    expect(result.current.sidebar.groups).toBe(result.current.search.groups);
  });

  it("StrictMode 下应只发起一次菜单请求", async () => {
    mockGetMenuTree.mockResolvedValue([]);

    const StrictWrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <MenusProvider>{children}</MenusProvider>
      </StrictMode>
    );

    const { result } = renderHook(() => useMenus(), {
      wrapper: StrictWrapper,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mockGetMenuTree).toHaveBeenCalledTimes(1);
  });

  it("卸载时应取消菜单请求", async () => {
    let signal: AbortSignal | undefined;
    mockGetMenuTree.mockImplementation((_type, nextSignal) => {
      signal = nextSignal;
      return new Promise(() => {});
    });

    const { unmount } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });

    expect(signal).toBeInstanceOf(AbortSignal);
    unmount();
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it("refreshMenus 应重新加载菜单", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({ menuId: "2", menuName: "页面", path: "/page" }),
    ]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mockGetMenuTree).toHaveBeenCalledTimes(1);

    result.current.refreshMenus();

    await waitFor(() => expect(mockGetMenuTree).toHaveBeenCalledTimes(2));
  });

  it("拿到 accessToken 后立即加载菜单，不等待 /auth/me 完成", async () => {
    authState.isReady = false;
    authState.accessToken = "token";
    mockGetMenuTree.mockResolvedValue([
      menu({ menuId: "2", menuName: "页面", path: "/page" }),
    ]);

    const { result } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });

    await waitFor(() => expect(mockGetMenuTree).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.groups.some((group) => group.label === "页面")).toBe(
      true,
    );
  });

  it("没有 accessToken 时不请求菜单", async () => {
    authState.isReady = false;
    authState.accessToken = null;
    mockGetMenuTree.mockResolvedValue([]);

    renderHook(() => useMenus(), { wrapper: MenusWrapper });

    await waitFor(() => expect(mockGetMenuTree).not.toHaveBeenCalled());
  });

  it("登出后清空菜单，重新登录后再次加载", async () => {
    mockGetMenuTree.mockResolvedValue([
      menu({ menuId: "2", menuName: "页面", path: "/page" }),
    ]);

    const { result, rerender } = renderHook(() => useMenus(), {
      wrapper: MenusWrapper,
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.groups).toHaveLength(2);

    authState.accessToken = null;
    rerender();
    await waitFor(() => expect(result.current.groups).toHaveLength(1));

    authState.accessToken = "new-token";
    rerender();
    await waitFor(() => expect(mockGetMenuTree).toHaveBeenCalledTimes(2));
  });
});
