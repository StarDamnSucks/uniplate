import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MenuIconPicker } from "../_components/menu-icon-picker";

describe("MenuIconPicker", () => {
  it("应支持搜索过滤并选择图标", async () => {
    const onChange = vi.fn();
    render(<MenuIconPicker value="" onChange={onChange} />);

    await userEvent.click(
      screen.getByRole("combobox", { name: "选择菜单图标" }),
    );
    await userEvent.type(screen.getByLabelText("搜索图标"), "用户");

    expect(
      screen.getByRole("button", { name: "选择图标 用户" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "选择图标 通知" }),
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "选择图标 用户" }),
    );
    expect(onChange).toHaveBeenCalledWith("ep:user");
  });

  it("搜索无结果时应显示空提示", async () => {
    render(<MenuIconPicker value="" onChange={vi.fn()} />);

    await userEvent.click(
      screen.getByRole("combobox", { name: "选择菜单图标" }),
    );
    await userEvent.type(screen.getByLabelText("搜索图标"), "不存在的图标");

    expect(screen.getByText("未找到图标")).toBeInTheDocument();
  });
});
