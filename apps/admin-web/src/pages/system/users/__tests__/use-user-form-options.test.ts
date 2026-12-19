import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { itemAt } from "@test/array";
import type { SysDeptOption } from "@/services/dept";
import type { SysRole } from "@/services/role";

import { useUserFormOptions } from "../_components/use-user-form-options";

vi.mock("@/services/dept", () => ({ getDeptOptions: vi.fn() }));
vi.mock("@/services/role", () => ({ getRoleOptions: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { getDeptOptions } from "@/services/dept";
import { getRoleOptions } from "@/services/role";
import { toast } from "sonner";

const mockGetDeptOptions = vi.mocked(getDeptOptions);
const mockGetRoleOptions = vi.mocked(getRoleOptions);

function dept(
  id: string,
  deptName: string,
  children?: SysDeptOption[],
): SysDeptOption {
  return { id, deptName, parentId: "0", children };
}

const role: SysRole = {
  id: "1",
  roleName: "管理员",
  roleKey: "admin",
  roleSort: 0,
  dataScope: 1,
  status: 1,
  isSystem: false,
  createTime: "",
  updateTime: "",
};

describe("useUserFormOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDeptOptions.mockResolvedValue([
      dept("1", "总部", [dept("2", "研发部")]),
    ]);
    mockGetRoleOptions.mockResolvedValue([role]);
  });

  it("打开时应加载并展平部门与角色选项", async () => {
    const { result } = renderHook(() =>
      useUserFormOptions(true, { isAdmin: true }),
    );

    await waitFor(() => expect(result.current.deptOptions).toHaveLength(2));
    expect(result.current.deptOptions).toEqual([
      { id: "1", name: "总部" },
      { id: "2", name: "研发部" },
    ]);
    expect(result.current.roleOptions).toEqual([role]);
    expect(result.current.optionsError).toBe(false);
  });

  it("非超管应只返回自己已持有的角色", async () => {
    mockGetRoleOptions.mockResolvedValue([
      role,
      { ...role, id: "2", roleName: "访客", roleKey: "viewer" },
    ]);

    const { result } = renderHook(() =>
      useUserFormOptions(true, { isAdmin: false, currentRoles: ["admin"] }),
    );

    await waitFor(() => expect(result.current.roleOptions).toHaveLength(1));
    expect(itemAt(result.current.roleOptions, 0).roleKey).toBe("admin");
  });

  it("加载期间 optionsLoading 应为 true，完成后置为 false", async () => {
    let resolveDept: (value: SysDeptOption[]) => void = () => {};
    mockGetDeptOptions.mockReturnValue(
      new Promise<SysDeptOption[]>((resolve) => {
        resolveDept = resolve;
      }),
    );

    const { result } = renderHook(() =>
      useUserFormOptions(true, { isAdmin: true }),
    );

    expect(result.current.optionsLoading).toBe(true);

    await act(async () => {
      resolveDept([dept("1", "总部")]);
    });

    await waitFor(() => expect(result.current.optionsLoading).toBe(false));
    expect(result.current.deptOptions).toEqual([{ id: "1", name: "总部" }]);
  });

  it("关闭时不应发起请求", () => {
    renderHook(() => useUserFormOptions(false));
    expect(mockGetDeptOptions).not.toHaveBeenCalled();
    expect(mockGetRoleOptions).not.toHaveBeenCalled();
  });

  it("加载失败应标记错误并支持重试", async () => {
    mockGetDeptOptions.mockRejectedValueOnce(new Error("boom"));

    const { result } = renderHook(() =>
      useUserFormOptions(true, { isAdmin: true }),
    );

    await waitFor(() => expect(result.current.optionsError).toBe(true));
    expect(toast.error).toHaveBeenCalledWith("加载部门或角色列表失败");

    act(() => result.current.retryOptions());

    await waitFor(() => expect(result.current.deptOptions).toHaveLength(2));
    expect(result.current.optionsError).toBe(false);
  });
});
