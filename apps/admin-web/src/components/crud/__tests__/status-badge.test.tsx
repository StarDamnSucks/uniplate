/**
 * @file StatusBadge 组件测试
 *
 * 覆盖场景：
 * - 正常/停用状态渲染
 * - 自定义 metaMap
 * - 未知状态兜底
 * - MetaBadge 渲染
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusBadge, MetaBadge } from "../status-badge";

describe("StatusBadge", () => {
  it("status=1 应显示「正常」", () => {
    render(<StatusBadge status={1} />);
    expect(screen.getByText("正常")).toBeInTheDocument();
  });

  it("status=0 应显示「停用」", () => {
    render(<StatusBadge status={0} />);
    expect(screen.getByText("停用")).toBeInTheDocument();
  });

  it("未知状态应显示状态值", () => {
    render(<StatusBadge status={99} />);
    expect(screen.getByText("99")).toBeInTheDocument();
  });

  it("自定义 metaMap 应覆盖默认标签", () => {
    render(
      <StatusBadge
        status={2}
        metaMap={{
          2: { label: "待审", className: "border-yellow-200 text-yellow-700" },
        }}
      />,
    );
    expect(screen.getByText("待审")).toBeInTheDocument();
  });
});

describe("MetaBadge", () => {
  it("应渲染自定义标签和样式", () => {
    render(
      <MetaBadge
        meta={{ label: "通知", className: "border-sky-200 text-sky-700" }}
      />,
    );
    expect(screen.getByText("通知")).toBeInTheDocument();
  });
});
