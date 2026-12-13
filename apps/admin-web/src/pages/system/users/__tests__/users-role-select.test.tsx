import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { SysRole } from "@/services/role";

import { UserRoleSelect } from "../_components/users-role-select";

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

const roleOptions = [role("1", "管理员"), role("2", "普通角色")];

describe("UserRoleSelect", () => {
  it("选择角色时应回调角色 ID", async () => {
    const onToggle = vi.fn();
    render(
      <UserRoleSelect
        roleOptions={roleOptions}
        selectedRoleIds={["1"]}
        roleNames={new Map([["1", "管理员"]])}
        disabled={false}
        onToggle={onToggle}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "选择角色" });
    expect(trigger).toHaveTextContent("1 个角色");
    await userEvent.click(trigger);
    await userEvent.click(screen.getByText("普通角色"));

    expect(onToggle).toHaveBeenCalledWith("2");
  });

  it("已停用角色应通过角色名兜底展示并可移除", async () => {
    const onToggle = vi.fn();
    render(
      <UserRoleSelect
        roleOptions={roleOptions}
        selectedRoleIds={["9"]}
        roleNames={new Map([["9", "历史角色"]])}
        disabled={false}
        onToggle={onToggle}
      />,
    );

    expect(screen.getByText("历史角色")).toBeInTheDocument();
    expect(screen.getByText("（已停用）")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "移除角色 历史角色" }),
    );
    expect(onToggle).toHaveBeenCalledWith("9");
  });

  it("禁用时应提示不能修改自己的角色", async () => {
    const onToggle = vi.fn();
    render(
      <UserRoleSelect
        roleOptions={roleOptions}
        selectedRoleIds={[]}
        roleNames={new Map()}
        disabled
        onToggle={onToggle}
      />,
    );

    expect(screen.getByRole("combobox", { name: "选择角色" })).toBeDisabled();
    expect(screen.getByText("不能修改自己的状态和角色。")).toBeInTheDocument();
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("角色选项加载中应禁用并显示加载提示", () => {
    render(
      <UserRoleSelect
        roleOptions={[]}
        selectedRoleIds={[]}
        roleNames={new Map()}
        disabled={false}
        loading
        onToggle={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "选择角色" });
    expect(trigger).toHaveTextContent("加载中…");
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("aria-busy", "true");
  });
});
