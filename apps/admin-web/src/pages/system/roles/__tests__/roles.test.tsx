/**
 * @file 角色管理页面组件测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { itemAt } from "@test/array";
import { renderWithProviders } from "@test/utils";
import { RolesTable } from "../_components/roles-table";
import { updateRole } from "@/services/role";
import type { ListRoleParams, SysRole } from "@/services/role";

vi.mock("@/services/role", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/role")>();
  return {
    ...actual,
    updateRole: vi.fn(),
  };
});

const mockRoles: SysRole[] = [
  {
    id: "1",
    roleName: "超级管理员",
    roleKey: "admin",
    roleSort: 1,
    dataScope: 1,
    status: 1,
    isSystem: true,
    remark: "全部权限",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    roleName: "普通用户",
    roleKey: "user",
    roleSort: 2,
    dataScope: 5,
    status: 0,
    isSystem: false,
    remark: "",
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
];

describe("Roles Page Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    roles: mockRoles,
    total: 2,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListRoleParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/roles");
  });

  it("应渲染卡片标题", () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    expect(screen.getByText("角色管理")).toBeInTheDocument();
  });

  it("应渲染角色列表数据", () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    expect(screen.getByText("超级管理员")).toBeInTheDocument();
    expect(screen.getByText("普通用户")).toBeInTheDocument();
  });

  it("空数据时应渲染正确", () => {
    renderWithProviders(<RolesTable {...defaultProps} roles={[]} total={0} />);
    expect(screen.getByText("角色管理")).toBeInTheDocument();
  });

  it("加载状态应禁用刷新按钮", () => {
    renderWithProviders(<RolesTable {...defaultProps} loading={true} />);
    expect(screen.getByText("刷新").closest("button")).toBeDisabled();
  });

  it("点击新建角色按钮应打开对话框", async () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建角色"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("新建角色时保存置灰应给出常驻原因提示", async () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建角色"));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    expect(screen.getByText("填写角色名称后才能保存")).toBeInTheDocument();
    expect(screen.getByText("填写权限标识后才能保存")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    await userEvent.type(screen.getByLabelText("角色名称"), "运营");
    await userEvent.type(screen.getByLabelText("权限标识"), "operator");

    await waitFor(() => {
      expect(
        screen.queryByText("填写角色名称后才能保存"),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    });
  });

  it("系统内置角色的权限标识与状态应禁用", async () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    await userEvent.click(
      screen.getByRole("button", { name: "操作 超级管理员" }),
    );
    await userEvent.click(screen.getByText("编辑角色"));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("权限标识")).toBeDisabled();
    expect(screen.getByLabelText("状态")).toBeDisabled();
  });

  it("普通角色的权限标识与状态应保持可编辑", async () => {
    renderWithProviders(<RolesTable {...defaultProps} />);
    await userEvent.click(
      screen.getByRole("button", { name: "操作 普通用户" }),
    );
    await userEvent.click(screen.getByText("编辑角色"));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByLabelText("权限标识")).toBeEnabled();
    expect(screen.getByLabelText("状态")).toBeEnabled();
  });

  it("编辑系统内置角色时应禁用名称/数据权限，并剔除不可修改字段", async () => {
    vi.mocked(updateRole).mockResolvedValue(itemAt(mockRoles, 0));
    renderWithProviders(<RolesTable {...defaultProps} />);
    await userEvent.click(
      screen.getByRole("button", { name: "操作 超级管理员" }),
    );
    await userEvent.click(screen.getByText("编辑角色"));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    expect(screen.getByLabelText("角色名称")).toBeDisabled();
    expect(screen.getByLabelText("权限标识")).toBeDisabled();
    expect(screen.getByLabelText("数据权限")).toBeDisabled();
    expect(screen.getByLabelText("状态")).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateRole).toHaveBeenCalledTimes(1));
    const [roleId, payload] = itemAt(vi.mocked(updateRole).mock.calls, 0);
    expect(roleId).toBe("1");
    expect(payload).not.toHaveProperty("roleName");
    expect(payload).not.toHaveProperty("roleKey");
    expect(payload).not.toHaveProperty("dataScope");
    expect(payload).not.toHaveProperty("status");
  });

  it("搜索角色名称应触发参数变更", async () => {
    vi.useFakeTimers();
    renderWithProviders(<RolesTable {...defaultProps} />);

    const searchInputs = screen.getAllByPlaceholderText("搜索角色名称");
    fireEvent.change(itemAt(searchInputs, 0), { target: { value: "管理员" } });

    vi.advanceTimersByTime(300);
    expect(mockOnParamsChange).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
