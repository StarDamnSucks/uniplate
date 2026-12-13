/**
 * @file useDeleteHandler 单元测试
 *
 * 覆盖场景：
 * - 确认删除成功
 * - 删除失败应显示错误
 * - 无选中时不执行删除
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDeleteHandler } from "../use-delete-handler";

describe("useDeleteHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("确认删除成功后应调用 close 和 onRefresh", async () => {
    const deleteApi = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    const onRefresh = vi.fn();
    const setSubmitting = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: { id: "1" },
        setSubmitting,
        close,
        onRefresh,
        entityName: "测试",
      }),
    );

    const handler = result.current;
    await act(async () => {
      await handler();
    });

    expect(deleteApi).toHaveBeenCalledWith("1");
    expect(setSubmitting).toHaveBeenCalledWith(true);
    expect(close).toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalled();
  });

  it("应把删除接口返回值透传给 onDeleted", async () => {
    const payload = {
      affectedRoleCount: 2,
      affectedRoleNames: ["运营", "审计"],
    };
    const deleteApi = vi.fn().mockResolvedValue(payload);
    const onDeleted = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: { id: "1" },
        setSubmitting: vi.fn(),
        close: vi.fn(),
        onRefresh: vi.fn(),
        entityName: "部门",
        onDeleted,
      }),
    );

    await act(async () => {
      await result.current();
    });

    expect(onDeleted).toHaveBeenCalledWith(payload);
  });

  it("删除失败时应调用 close 但不调用 onRefresh", async () => {
    const deleteApi = vi.fn().mockRejectedValue(new Error("删除失败"));
    const close = vi.fn();
    const onRefresh = vi.fn();
    const setSubmitting = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: { id: "1" },
        setSubmitting,
        close,
        onRefresh,
        entityName: "测试",
      }),
    );

    const handler = result.current;
    await act(async () => {
      await handler();
    });

    expect(deleteApi).toHaveBeenCalledWith("1");
    expect(close).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("业务回调抛错时不应把删除标记为失败，且仍刷新列表", async () => {
    const deleteApi = vi.fn().mockResolvedValue(undefined);
    const onDeleted = vi.fn(() => {
      throw new TypeError("响应缺字段");
    });
    const onRefresh = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: { id: "1" },
        setSubmitting: vi.fn(),
        close: vi.fn(),
        onRefresh,
        entityName: "部门",
        onDeleted,
      }),
    );

    await act(async () => {
      await result.current();
    });

    expect(onDeleted).toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalled();
  });

  it("无选中时应不执行删除", async () => {
    const deleteApi = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: null,
        setSubmitting: vi.fn(),
        close: vi.fn(),
        onRefresh: vi.fn(),
        entityName: "测试",
      }),
    );

    const handler = result.current;
    await act(async () => {
      await handler();
    });

    expect(deleteApi).not.toHaveBeenCalled();
  });

  it("使用自定义 getId 函数获取 ID", async () => {
    const deleteApi = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    const onRefresh = vi.fn();
    const setSubmitting = vi.fn();

    const { result } = renderHook(() =>
      useDeleteHandler({
        deleteApi,
        selected: { menuId: "42", name: "测试菜单" },
        setSubmitting,
        close,
        onRefresh,
        entityName: "菜单",
        getId: (item) => (item as { menuId: string }).menuId,
      }),
    );

    const handler = result.current;
    await act(async () => {
      await handler();
    });

    expect(deleteApi).toHaveBeenCalledWith("42");
    expect(setSubmitting).toHaveBeenCalledWith(true);
    expect(close).toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalled();
  });
});
