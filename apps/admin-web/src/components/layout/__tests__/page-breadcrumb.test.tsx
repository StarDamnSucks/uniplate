import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getMenuTree } from "@/services/menu";
import { MenusProvider } from "@/hooks/use-menus";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";

import { PageBreadcrumb } from "../page-breadcrumb";

vi.mock("@/services/menu", () => ({
  getMenuTree: vi.fn(),
}));

const mockGetMenuTree = vi.mocked(getMenuTree);

describe("PageBreadcrumb", () => {
  beforeEach(() => {
    mockGetMenuTree.mockReset();
    mockGetMenuTree.mockResolvedValue([]);
  });

  it("应渲染完整的多级父级层级", async () => {
    const store = createAuthStore({
      accessToken: "test-token",
      isReady: true,
      permissions: ["*:*:*"],
    });

    render(
      <AuthStoreContext.Provider value={store}>
        <MemoryRouter initialEntries={["/system/logs/operation"]}>
          <MenusProvider>
            <PageBreadcrumb />
          </MenusProvider>
        </MemoryRouter>
      </AuthStoreContext.Provider>,
    );

    expect(await screen.findByText("系统管理")).toBeInTheDocument();
    expect(screen.getByText("日志管理")).toBeInTheDocument();
    expect(screen.getByText("操作日志")).toBeInTheDocument();
  });
});
