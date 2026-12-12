/**
 * @file useRoleDeptScope 测试
 *
 * 覆盖「切换数据权限不丢弃未保存的自定义部门勾选」。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDeptOptions } from "@/services/dept";
import { getRoleDepts, type SysRole } from "@/services/role";

import { useRoleDeptScope } from "../_components/use-role-dept-scope";

vi.mock("@/services/dept", () => ({
  getDeptOptions: vi.fn(),
}));

vi.mock("@/services/role", () => ({
  getRoleDepts: vi.fn(),
}));

const mockGetDeptOptions = vi.mocked(getDeptOptions);
const mockGetRoleDepts = vi.mocked(getRoleDepts);

const role: SysRole = {
  id: "9",
  roleName: "运营",
  roleKey: "operator",
  roleSort: 3,
  dataScope: 2,
  status: 1,
  isSystem: false,
  remark: "",
  createTime: "2026-01-01T00:00:00.000Z",
  updateTime: "2026-01-01T00:00:00.000Z",
};

describe("useRoleDeptScope", () => {
  beforeEach(() => {
    mockGetDeptOptions.mockReset();
    mockGetRoleDepts.mockReset();
    mockGetDeptOptions.mockResolvedValue([
      {
        id: "1",
        deptName: "总部",
        parentId: "0",
      },
    ]);
    mockGetRoleDepts.mockResolvedValue(["1", "2"]);
  });

  it("切换数据权限往返后应保留未保存的自定义部门勾选", async () => {
    const { result, rerender } = renderHook(
      (props: { dataScope: string }) =>
        useRoleDeptScope({
          open: true,
          isEdit: true,
          selectedRole: role,
          dataScope: props.dataScope,
        }),
      { initialProps: { dataScope: "2" } },
    );

    await waitFor(() => expect(result.current.selectedDeptIds.size).toBe(2));

    act(() => result.current.toggleDept("3", true));
    expect(result.current.selectedDeptIds.has("3")).toBe(true);

    // 切到「全部数据」再切回「自定义数据」
    rerender({ dataScope: "1" });
    rerender({ dataScope: "2" });

    // 往返切换只控制显隐，不重复拉取服务端基线
    expect(mockGetRoleDepts).toHaveBeenCalledTimes(1);

    // 服务端基线保持不变，用户勾选不被覆盖
    expect(Array.from(result.current.initialDeptIds).sort()).toEqual([
      "1",
      "2",
    ]);
    expect(Array.from(result.current.selectedDeptIds).sort()).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  it("切换到另一个角色时应重置为用户在该角色下的服务端基线", async () => {
    const { result, rerender } = renderHook(
      (props: { roleId: string }) =>
        useRoleDeptScope({
          open: true,
          isEdit: true,
          selectedRole: { ...role, id: props.roleId },
          dataScope: "2",
        }),
      { initialProps: { roleId: "9" } },
    );

    await waitFor(() => expect(result.current.selectedDeptIds.size).toBe(2));
    act(() => result.current.toggleDept("3", true));

    mockGetRoleDepts.mockResolvedValue(["4"]);
    rerender({ roleId: "10" });

    await waitFor(() =>
      expect(Array.from(result.current.selectedDeptIds)).toEqual(["4"]),
    );
    expect(Array.from(result.current.initialDeptIds)).toEqual(["4"]);
  });
});
