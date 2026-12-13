/**
 * @file useCrudDialog Hook 测试
 *
 * 覆盖场景：
 * - 初始状态
 * - openCreate 设置状态
 * - openEdit 设置选中项
 * - openDelete 设置选中项
 * - close 重置状态
 * - isCreate/isEdit/isDelete 计算属性
 */
import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useCrudDialog } from "../use-crud-dialog";

describe("useCrudDialog", () => {
  it("初始状态应为 null/空", () => {
    const { result } = renderHook(() => useCrudDialog());
    expect(result.current.action).toBeNull();
    expect(result.current.selected).toBeNull();
    expect(result.current.submitting).toBe(false);
    expect(result.current.isOpen).toBe(false);
    expect(result.current.isCreate).toBe(false);
    expect(result.current.isEdit).toBe(false);
    expect(result.current.isDelete).toBe(false);
  });

  it("openCreate 应设置 action=create", () => {
    const { result } = renderHook(() => useCrudDialog());
    act(() => result.current.openCreate());
    expect(result.current.action).toBe("create");
    expect(result.current.isCreate).toBe(true);
    expect(result.current.isOpen).toBe(true);
    expect(result.current.selected).toBeNull();
  });

  it("openEdit 应设置选中项和 action=edit", () => {
    const { result } = renderHook(() => useCrudDialog<{ id: number }>());
    const item = { id: 42 };
    act(() => result.current.openEdit(item));
    expect(result.current.action).toBe("edit");
    expect(result.current.isEdit).toBe(true);
    expect(result.current.isOpen).toBe(true);
    expect(result.current.selected).toEqual(item);
  });

  it("openDelete 应设置选中项和 action=delete", () => {
    const { result } = renderHook(() => useCrudDialog<{ id: number }>());
    const item = { id: 99 };
    act(() => result.current.openDelete(item));
    expect(result.current.action).toBe("delete");
    expect(result.current.isDelete).toBe(true);
    expect(result.current.isOpen).toBe(true);
  });

  it("close 应重置所有状态", () => {
    const { result } = renderHook(() => useCrudDialog<{ id: number }>());
    act(() => result.current.openEdit({ id: 1 }));
    act(() => result.current.setSubmitting(true));
    act(() => result.current.close());
    expect(result.current.action).toBeNull();
    expect(result.current.selected).toBeNull();
    expect(result.current.submitting).toBe(false);
    expect(result.current.isOpen).toBe(false);
  });

  it("openCreate 后 submitting 重置为 false", () => {
    const { result } = renderHook(() => useCrudDialog());
    act(() => result.current.setSubmitting(true));
    act(() => result.current.openCreate());
    expect(result.current.submitting).toBe(false);
  });

  it("setSubmitting 应正确设置状态", () => {
    const { result } = renderHook(() => useCrudDialog());
    act(() => result.current.setSubmitting(true));
    expect(result.current.submitting).toBe(true);
    act(() => result.current.setSubmitting(false));
    expect(result.current.submitting).toBe(false);
  });
});
