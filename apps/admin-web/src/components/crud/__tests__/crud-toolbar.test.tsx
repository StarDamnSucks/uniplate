/**
 * @file CrudHeader / CrudFilters 组件测试
 *
 * 覆盖场景：
 * - 标题/描述/操作区结构
 * - 新建/刷新按钮
 * - 搜索字段、状态筛选、额外筛选
 * - 已选计数与标签
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CrudFilters, CrudHeader } from "../crud-toolbar";

describe("CrudHeader", () => {
  it("应渲染标题、描述和 card-action 操作区", () => {
    const { container } = render(
      <CrudHeader
        title="用户管理"
        description="管理系统用户"
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("用户管理")).toBeInTheDocument();
    expect(screen.getByText("管理系统用户")).toBeInTheDocument();
    expect(
      container.querySelector('[data-slot="card-action"]'),
    ).toBeInTheDocument();
  });

  it("无可渲染操作时不应输出空 card-action 操作区", () => {
    const { container } = render(
      <CrudHeader title="用户管理" description="管理系统用户" />,
    );
    expect(
      container.querySelector('[data-slot="card-action"]'),
    ).not.toBeInTheDocument();
  });

  it("新建按钮点击应触发 onCreate 回调", () => {
    const onCreate = vi.fn();
    render(
      <CrudHeader
        title="测试"
        description="测试描述"
        createText="新建用户"
        onCreate={onCreate}
      />,
    );
    fireEvent.click(screen.getByText("新建用户"));
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it("刷新按钮点击应触发 onRefresh 回调", () => {
    const onRefresh = vi.fn();
    render(
      <CrudHeader title="测试" description="测试描述" onRefresh={onRefresh} />,
    );
    fireEvent.click(screen.getByText("刷新"));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("加载中时应禁用刷新按钮", () => {
    render(
      <CrudHeader
        title="测试"
        description="测试描述"
        loading={true}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("刷新")).toBeDisabled();
  });

  it("showCreate=false 时不应显示新建按钮", () => {
    render(
      <CrudHeader
        title="测试"
        description="测试描述"
        showCreate={false}
        onCreate={vi.fn()}
      />,
    );
    expect(screen.queryByText("新建")).not.toBeInTheDocument();
  });
});

describe("CrudFilters", () => {
  const searchFields = [
    {
      key: "username",
      placeholder: "搜索用户名",
      value: "",
      onChange: vi.fn(),
    },
  ];

  it("无任何筛选时应返回 null", () => {
    const { container } = render(<CrudFilters />);
    expect(container).toBeEmptyDOMElement();
  });

  it("应渲染搜索字段", () => {
    render(<CrudFilters searchFields={searchFields} />);
    expect(
      screen.getByRole("textbox", { name: "搜索用户名" }),
    ).toBeInTheDocument();
  });

  it("清空筛选后输入框应同步清空（即使受控值本来就是空串）", async () => {
    // 回归：搜索输入下沉到 CrudFilters 内部后，清空筛选时受控值
    // 前后都是 ""，仅靠 value 变化无法通知输入框重置。
    const onChange = vi.fn();
    const { rerender } = render(
      <CrudFilters
        searchFields={[
          {
            key: "username",
            placeholder: "搜索用户名",
            value: "",
            resetToken: 0,
            onChange,
          },
        ]}
      />,
    );

    const input = screen.getByRole("textbox", { name: "搜索用户名" });
    fireEvent.change(input, { target: { value: "abc" } });
    expect(input).toHaveValue("abc");

    rerender(
      <CrudFilters
        searchFields={[
          {
            key: "username",
            placeholder: "搜索用户名",
            value: "",
            resetToken: 1,
            onChange,
          },
        ]}
      />,
    );

    expect(input).toHaveValue("");
  });

  it("应渲染状态筛选", () => {
    render(
      <CrudFilters
        statusFilter={{
          value: "All",
          onValueChange: vi.fn(),
          options: [
            { value: "All", label: "全部状态" },
            { value: "1", label: "正常" },
          ],
        }}
      />,
    );
    expect(screen.getByText("全部状态")).toBeInTheDocument();
    expect(screen.getByText("状态:")).toBeInTheDocument();
  });

  it("应渲染额外筛选控件", () => {
    render(
      <CrudFilters
        searchFields={searchFields}
        extraFilters={<button type="button">业务类型</button>}
      />,
    );
    expect(screen.getByText("业务类型")).toBeInTheDocument();
  });

  it("应显示已选计数", () => {
    render(<CrudFilters searchFields={searchFields} selectedCount={3} />);
    expect(
      screen.getByText(
        (content) => content.includes("已选") && content.includes("3"),
      ),
    ).toBeInTheDocument();
  });

  it("selectedCount=0 时不显示计数", () => {
    render(<CrudFilters searchFields={searchFields} selectedCount={0} />);
    expect(
      screen.queryByText((content) => content.includes("已选")),
    ).not.toBeInTheDocument();
  });

  it("应渲染已选标签并支持删除", () => {
    const onRemove = vi.fn();
    render(
      <CrudFilters
        searchFields={searchFields}
        selectedTags={[{ key: "1", label: "用户1", onRemove }]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "移除 用户1" }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
});
