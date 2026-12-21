/**
 * @file 菜单管理页面组件测试
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@test/utils";
import { stubVirtualViewport } from "@test/virtual-viewport";
import type { SysMenu } from "@/services/menu";
import { MenuTable } from "../_components/menu-table";
import { mockMenus } from "@test/fixtures";

describe("菜单管理页面", () => {
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    menus: mockMenus,
    loading: false,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/menus");
  });

  it("应渲染树形菜单结构", () => {
    renderWithProviders(<MenuTable {...defaultProps} />);
    expect(screen.getByText("系统管理")).toBeInTheDocument();
  });

  it("应打开新建菜单对话框", async () => {
    renderWithProviders(<MenuTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建菜单"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("空数据时应显示暂无菜单数据", () => {
    renderWithProviders(<MenuTable {...defaultProps} menus={[]} />);
    expect(screen.getByText("暂无菜单数据")).toBeInTheDocument();
  });

  it("加载失败应显示错误与重试", () => {
    renderWithProviders(<MenuTable {...defaultProps} error="获取菜单树失败" />);
    expect(screen.getByRole("alert")).toHaveTextContent("获取菜单树失败");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("加载状态应禁用刷新按钮", () => {
    renderWithProviders(<MenuTable {...defaultProps} loading={true} />);
    expect(screen.getByText("刷新").closest("button")).toBeDisabled();
  });

  it("编辑菜单时父级下拉应排除自身及后代", async () => {
    renderWithProviders(<MenuTable {...defaultProps} />);
    await userEvent.click(screen.getByRole("button", { name: "展开菜单" }));
    await userEvent.click(screen.getByRole("button", { name: "编辑用户管理" }));

    const dialog = await screen.findByRole("dialog", { name: "编辑菜单" });
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "父级菜单" }),
    );

    expect(
      screen.getByRole("option", { name: /系统管理/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /用户管理/ }),
    ).not.toBeInTheDocument();
  });
});

describe("菜单管理页面 大数据量渲染", () => {
  let restoreViewport: () => void;

  beforeAll(() => {
    restoreViewport = stubVirtualViewport();
  });
  afterAll(() => restoreViewport());

  it("展开一万个菜单节点后只渲染可视区行", async () => {
    const base = mockMenus[0]!;
    const bigMenus: SysMenu[] = [
      {
        ...base,
        menuName: "根菜单",
        children: Array.from({ length: 9999 }, (_, index) => ({
          ...base,
          menuId: String(index + 2),
          menuName: `菜单${index + 2}`,
          parentId: "1",
          children: [],
        })),
      },
    ];

    renderWithProviders(
      <MenuTable menus={bigMenus} loading={false} onRefresh={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "展开菜单" }));

    expect(screen.getAllByRole("row").length).toBeLessThan(80);
    expect(screen.getByText("菜单2")).toBeInTheDocument();
    expect(screen.queryByText("菜单9999")).not.toBeInTheDocument();
  });
});
