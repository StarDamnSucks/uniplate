import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getMenuTree, type SysMenu } from "@/services/menu";
import { MenusProvider } from "@/hooks/use-menus";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";

import { SearchDialog } from "../search-dialog";

vi.mock("@/services/menu", () => ({
  getMenuTree: vi.fn(),
}));

const mockGetMenuTree = vi.mocked(getMenuTree);

const menus: SysMenu[] = [
  {
    menuId: "1",
    menuName: "系统管理",
    menuType: 0,
    metaInfo: "{}",
    parentId: "0",
    status: 1,
    orderNum: 1,
    createTime: "",
    updateTime: "",
    children: [
      {
        menuId: "2",
        menuName: "用户管理",
        menuType: 1,
        metaInfo: "{}",
        parentId: "1",
        path: "/system/users",
        status: 1,
        orderNum: 1,
        createTime: "",
        updateTime: "",
        children: [],
      },
    ],
  },
];

function renderDialog() {
  const store = createAuthStore({
    accessToken: "test-token",
    isReady: true,
    permissions: ["*:*:*"],
  });

  render(
    <AuthStoreContext.Provider value={store}>
      <MemoryRouter>
        <MenusProvider>
          <SearchDialog />
        </MenusProvider>
      </MemoryRouter>
    </AuthStoreContext.Provider>,
  );
}

describe("SearchDialog", () => {
  beforeEach(() => {
    mockGetMenuTree.mockReset();
    mockGetMenuTree.mockResolvedValue(menus);
  });

  it("关闭后应清空查询，并支持快捷键开关", async () => {
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: /搜索/ }));
    const input = await screen.findByPlaceholderText("搜索页面、菜单…");
    await userEvent.type(input, "用户");
    expect(input).toHaveValue("用户");

    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    const reopenedInput = await screen.findByPlaceholderText("搜索页面、菜单…");
    expect(reopenedInput).toHaveValue("");
  });
});
