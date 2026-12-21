import { render, screen, waitFor } from "@testing-library/react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { SysMenu } from "@/services/menu";
import type { SysRole } from "@/services/role";
import { stubVirtualViewport } from "@test/virtual-viewport";

import { RolesMenuDialog } from "../_components/roles-menu-dialog";

vi.mock("@/services/menu", () => ({
  getAllMenus: vi.fn(),
}));

vi.mock("@/services/role", () => ({
  assignRoleMenus: vi.fn(),
  getRoleMenus: vi.fn(),
}));

import { assignRoleMenus, getRoleMenus } from "@/services/role";
import { getAllMenus } from "@/services/menu";

const mockGetAllMenus = vi.mocked(getAllMenus);
const mockGetRoleMenus = vi.mocked(getRoleMenus);

function menu(partial: Partial<SysMenu>): SysMenu {
  return {
    menuId: "1",
    menuName: "菜单",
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

function role(id: string, roleName: string): SysRole {
  return {
    id,
    roleName,
    roleKey: `role_${id}`,
    roleSort: 0,
    dataScope: 1,
    status: 1,
    isSystem: false,
    createTime: "",
    updateTime: "",
  };
}

describe("RolesMenuDialog 并发切换", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAllMenus.mockResolvedValue([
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
          }),
        ],
      }),
    ]);
  });

  it("旧角色响应晚到不应覆盖当前角色的已选菜单", async () => {
    let resolveA: ((value: string[]) => void) | undefined;
    let resolveB: ((value: string[]) => void) | undefined;
    mockGetRoleMenus.mockImplementation((roleId) => {
      if (roleId === "1") {
        return new Promise<string[]>((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise<string[]>((resolve) => {
        resolveB = resolve;
      });
    });

    const { rerender } = render(
      <RolesMenuDialog
        open
        selectedRole={role("1", "角色A")}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    rerender(
      <RolesMenuDialog
        open
        selectedRole={role("2", "角色B")}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    resolveB?.([]);
    const userMenu = await screen.findByRole("checkbox", {
      name: /用户管理/,
    });
    await waitFor(() => expect(userMenu).not.toBeChecked());

    resolveA?.(["2"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(userMenu).not.toBeChecked();
  });

  it("加载失败时应禁用保存，避免静默清空角色权限", async () => {
    mockGetAllMenus.mockRejectedValue(new Error("boom"));
    mockGetRoleMenus.mockResolvedValue([]);

    render(
      <RolesMenuDialog
        open
        selectedRole={role("1", "角色A")}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(await screen.findByText(/菜单权限加载失败/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存权限" })).toBeDisabled();
    expect(assignRoleMenus).not.toHaveBeenCalled();
  });
});

describe("RolesMenuDialog 大数据量渲染", () => {
  let restoreViewport: () => void;

  beforeAll(() => {
    restoreViewport = stubVirtualViewport();
  });
  afterAll(() => restoreViewport());

  it("一万个菜单节点只渲染可视区行", async () => {
    const children = Array.from({ length: 9999 }, (_, index) =>
      menu({
        menuId: String(index + 2),
        menuName: `菜单${index + 2}`,
        parentId: "1",
      }),
    );
    mockGetAllMenus.mockResolvedValue([
      menu({ menuId: "1", menuName: "根菜单", menuType: 0, children }),
    ]);
    mockGetRoleMenus.mockResolvedValue([]);

    render(
      <RolesMenuDialog
        open
        selectedRole={role("1", "角色A")}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(
      await screen.findByRole("checkbox", { name: /根菜单/ }),
    ).toBeInTheDocument();

    // 全部展开后可见行有 1 万个，但 DOM 里只保留视口附近的行
    expect(screen.getAllByRole("checkbox").length).toBeLessThan(100);
    expect(screen.getByText("菜单2")).toBeInTheDocument();
    expect(screen.queryByText("菜单9999")).not.toBeInTheDocument();
  });
});
