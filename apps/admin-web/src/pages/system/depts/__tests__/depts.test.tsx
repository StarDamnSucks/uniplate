/**
 * @file 部门管理页面组件测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@test/utils";
import { DeptTable } from "../_components/dept-table";
import { mockDepts } from "@test/fixtures";

// 编辑前会向服务端读取完整敏感字段；单测里直接给出明文
vi.mock("@/services/sensitive", () => ({
  revealSensitiveFields: vi.fn(async () => ({
    phone: "13800138000",
    email: "dept@example.com",
  })),
}));

describe("部门管理页面", () => {
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    depts: mockDepts,
    loading: false,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/depts");
  });

  it("应渲染树形部门结构", () => {
    renderWithProviders(<DeptTable {...defaultProps} />);
    expect(screen.getByText("总公司")).toBeInTheDocument();
    expect(screen.getByText("张总")).toBeInTheDocument();
  });

  it("应打开新建部门对话框", async () => {
    renderWithProviders(<DeptTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建部门"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("空数据时应显示暂无部门数据", () => {
    renderWithProviders(<DeptTable {...defaultProps} depts={[]} />);
    expect(screen.getByText("暂无部门数据")).toBeInTheDocument();
  });

  it("加载失败应显示错误与重试", () => {
    renderWithProviders(<DeptTable {...defaultProps} error="获取部门树失败" />);
    expect(screen.getByRole("alert")).toHaveTextContent("获取部门树失败");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("加载状态应禁用刷新按钮", () => {
    renderWithProviders(<DeptTable {...defaultProps} loading={true} />);
    expect(screen.getByText("刷新").closest("button")).toBeDisabled();
  });

  it("新增子部门时应自动带入上级部门", async () => {
    renderWithProviders(<DeptTable {...defaultProps} />);
    await userEvent.click(screen.getByRole("button", { name: "展开部门" }));
    await userEvent.click(screen.getByRole("button", { name: "新增子技术部" }));

    const dialog = await screen.findByRole("dialog", { name: "新建部门" });
    expect(
      within(dialog).getByRole("combobox", { name: "上级部门" }),
    ).toHaveTextContent("技术部");
  });

  it("编辑部门时上级部门下拉应排除自身及后代", async () => {
    renderWithProviders(<DeptTable {...defaultProps} />);
    await userEvent.click(screen.getByRole("button", { name: "编辑总公司" }));

    const dialog = await screen.findByRole("dialog", { name: "编辑部门" });
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "上级部门" }),
    );

    expect(
      screen.getByRole("option", { name: /无（顶级部门）/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /技术部/ }),
    ).not.toBeInTheDocument();
  });
});
