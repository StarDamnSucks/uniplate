/**
 * @file DeleteConfirmDialog 组件测试
 *
 * 覆盖场景：
 * - 打开/关闭状态
 * - 显示实体名称和标识
 * - 确认删除回调
 * - 取消按钮
 * - 提交中状态
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DeleteConfirmDialog } from "../delete-confirm-dialog";

describe("DeleteConfirmDialog", () => {
  it("关闭时不显示", () => {
    const { container } = render(
      <DeleteConfirmDialog
        open={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    // Dialog 关闭时内容不应在 DOM 中
    expect(container.textContent).not.toContain("确认删除");
  });

  it("应使用 alertdialog 语义", () => {
    render(
      <DeleteConfirmDialog
        open={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        entityName="用户"
      />,
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("打开时应显示标题和确认按钮", () => {
    render(
      <DeleteConfirmDialog
        open={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        entityName="用户"
      />,
    );
    expect(screen.getByText("删除用户")).toBeInTheDocument();
    expect(screen.getByText("确认删除")).toBeInTheDocument();
  });

  it("应显示被删除对象的名称和标识", () => {
    render(
      <DeleteConfirmDialog
        open={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        entityName="用户"
        itemName="张三"
        itemIdentifier="zhangsan"
      />,
    );
    expect(
      screen.getByText((content) => content.includes("张三")),
    ).toBeInTheDocument();
    expect(screen.getByText(/zhangsan/)).toBeInTheDocument();
  });

  it("确认按钮点击应触发 onConfirm 回调", () => {
    const onConfirm = vi.fn();
    render(
      <DeleteConfirmDialog
        open={true}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(screen.getByText("确认删除"));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("取消按钮点击应触发 onClose 回调", () => {
    const onClose = vi.fn();
    render(
      <DeleteConfirmDialog open={true} onClose={onClose} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByText("取消"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("提交中时应禁用按钮并显示加载文案", () => {
    render(
      <DeleteConfirmDialog
        open={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        loading={true}
      />,
    );
    expect(screen.getByText("删除中...")).toBeDisabled();
    expect(screen.getByText("取消")).toBeDisabled();
  });
});
