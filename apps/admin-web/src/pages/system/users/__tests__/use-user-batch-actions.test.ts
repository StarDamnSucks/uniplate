import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { itemAt } from "@test/array";
import type { SysUser } from "@/services/user";

import { useUserBatchActions } from "../_components/use-user-batch-actions";

vi.mock("@/services/user", () => ({
  updateUser: vi.fn(),
  batchUpdateUserStatus: vi.fn(),
  batchDeleteUsers: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import {
  batchDeleteUsers,
  batchUpdateUserStatus,
  updateUser,
} from "@/services/user";

const mockUpdateUser = vi.mocked(updateUser);
const mockBatchUpdate = vi.mocked(batchUpdateUserStatus);
const mockBatchDelete = vi.mocked(batchDeleteUsers);

function user(partial: Partial<SysUser>): SysUser {
  return {
    id: "1",
    username: "user",
    nickname: "用户",
    status: 1,
    roleIds: [],
    roles: [],
    createTime: "",
    updateTime: "",
    ...partial,
  };
}

const users = [
  user({ id: "1", username: "active", nickname: "启用用户", status: 1 }),
  user({ id: "2", username: "inactive", nickname: "停用用户", status: 0 }),
];

function setup(selectedIds: string[] = []) {
  const resetSelection = vi.fn();
  const onRefresh = vi.fn();
  const hook = renderHook(() =>
    useUserBatchActions({
      users,
      getSelectedIds: () => selectedIds,
      resetSelection,
      onRefresh,
    }),
  );
  return { ...hook, resetSelection, onRefresh };
}

describe("useUserBatchActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateUser.mockResolvedValue(itemAt(users, 0));
  });

  it("停用启用中的用户应先二次确认", () => {
    const { result } = setup();

    act(() => result.current.handleToggleStatus(itemAt(users, 0)));

    expect(result.current.statusConfirm).toMatchObject({
      mode: "single",
      ids: ["1"],
      status: 0,
    });
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });

  it("启用已停用用户应直接提交并刷新", async () => {
    const { result, onRefresh } = setup();

    act(() => result.current.handleToggleStatus(itemAt(users, 1)));

    await waitFor(() =>
      expect(mockUpdateUser).toHaveBeenCalledWith("2", { status: 1 }),
    );
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
  });

  it("确认停用后应提交 status=0", async () => {
    const { result } = setup();

    act(() => result.current.handleToggleStatus(itemAt(users, 0)));
    await act(async () => {
      await result.current.confirmStatusChange();
    });

    expect(mockUpdateUser).toHaveBeenCalledWith("1", { status: 0 });
    expect(result.current.statusConfirm).toBeNull();
  });

  it("批量启用应提交选中 ID 并清空选择", async () => {
    const { result, resetSelection, onRefresh } = setup(["1", "2"]);

    act(() => result.current.handleBatchStatus(1));

    await waitFor(() =>
      expect(mockBatchUpdate).toHaveBeenCalledWith(["1", "2"], 1),
    );
    await waitFor(() => expect(resetSelection).toHaveBeenCalled());
    expect(onRefresh).toHaveBeenCalled();
  });

  it("批量停用应先确认再提交", async () => {
    const { result } = setup(["1", "2"]);

    act(() => result.current.handleBatchStatus(0));
    expect(result.current.statusConfirm).toMatchObject({
      mode: "batch",
      ids: ["1", "2"],
    });

    await act(async () => {
      await result.current.confirmStatusChange();
    });
    expect(mockBatchUpdate).toHaveBeenCalledWith(["1", "2"], 0);
  });

  it("批量删除应提交选中 ID 并关闭确认框", async () => {
    const { result, resetSelection } = setup(["1", "2"]);

    act(() => result.current.setBatchDeleteOpen(true));
    await act(async () => {
      await result.current.handleBatchDelete();
    });

    expect(mockBatchDelete).toHaveBeenCalledWith(["1", "2"]);
    expect(result.current.batchDeleteOpen).toBe(false);
    expect(resetSelection).toHaveBeenCalled();
  });
});
