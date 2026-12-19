/**
 * @file useCrudSearch Hook 测试
 *
 * 重点覆盖 clearFilters：
 * - 多个搜索字段必须一次性全部清空（共享防抖器只保留最后一次调用的历史缺陷）
 * - 清空后待执行的防抖搜索不得把旧值写回
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { itemAt } from "@test/array";
import { useCrudSearch, type CrudSearchField } from "../use-crud-search";

interface Params {
  pageNum?: number;
  pageSize?: number;
  username?: string;
  email?: string;
  status?: number;
}

const fields: [CrudSearchField<Params>, CrudSearchField<Params>] = [
  { key: "username", placeholder: "用户名" },
  { key: "email", placeholder: "邮箱" },
];

describe("useCrudSearch", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clearFilters 应一次性清空所有搜索字段与状态", () => {
    const onParamsChange = vi.fn();
    const params: Params = {
      pageNum: 2,
      pageSize: 10,
      username: "u",
      email: "e",
      status: 1,
    };

    const { result } = renderHook(() =>
      useCrudSearch<Params>({
        params,
        onParamsChange,
        fields,
        hasStatusFilter: true,
      }),
    );

    act(() => result.current.clearFilters());

    expect(onParamsChange).toHaveBeenCalledTimes(1);
    const updater = itemAt(onParamsChange.mock.calls, 0)[0] as (
      old: Params,
    ) => Params;
    const next = updater(params);

    expect(next.pageNum).toBe(1);
    expect(next.pageSize).toBe(10);
    expect(next.username).toBeUndefined();
    expect(next.email).toBeUndefined();
    expect(next.status).toBeUndefined();
  });

  it("多个字段连续输入应分别更新，不互相取消", () => {
    vi.useFakeTimers();
    const onParamsChange = vi.fn();
    const params: Params = { pageNum: 1 };

    const { result } = renderHook(() =>
      useCrudSearch<Params>({
        params,
        onParamsChange,
        fields,
      }),
    );

    act(() => itemAt(result.current.searchFields, 0).onChange("adm"));
    act(() => itemAt(result.current.searchFields, 1).onChange("a@b.com"));
    vi.advanceTimersByTime(500);

    expect(onParamsChange).toHaveBeenCalledTimes(2);
    let next = params;
    for (const [updater] of onParamsChange.mock.calls as Array<
      [(old: Params) => Params]
    >) {
      next = updater(next);
    }
    expect(next.username).toBe("adm");
    expect(next.email).toBe("a@b.com");
  });

  it("输入过程中 searchFields 引用应保持稳定（避免整表重渲染）", () => {
    const onParamsChange = vi.fn();
    const params: Params = { pageNum: 1 };

    const { result, rerender } = renderHook(() =>
      useCrudSearch<Params>({
        params,
        onParamsChange,
        fields: [fields[0]],
      }),
    );

    const before = result.current.searchFields;
    act(() => itemAt(result.current.searchFields, 0).onChange("abc"));
    rerender();

    // 输入值由 CrudFilters 内部持有，页面层的数组不应重建
    expect(result.current.searchFields).toBe(before);
  });

  it("清空筛选应推进 resetToken，通知输入框重置", () => {
    const onParamsChange = vi.fn();
    const params: Params = { pageNum: 1 };

    const { result } = renderHook(() =>
      useCrudSearch<Params>({
        params,
        onParamsChange,
        fields: [fields[0]],
      }),
    );

    const before = itemAt(result.current.searchFields, 0).resetToken;
    if (before === undefined) throw new Error("初始 resetToken 缺失");
    act(() => result.current.clearFilters());

    // 受控值前后都可能是空串，必须靠 token 变化通知输入框
    expect(itemAt(result.current.searchFields, 0).resetToken).toBe(before + 1);
  });

  it("清空后不应被待执行的防抖搜索覆盖", () => {
    vi.useFakeTimers();
    const onParamsChange = vi.fn();
    const params: Params = { pageNum: 1, username: "u" };

    const { result } = renderHook(() =>
      useCrudSearch<Params>({
        params,
        onParamsChange,
        fields: [fields[0]],
      }),
    );

    act(() => itemAt(result.current.searchFields, 0).onChange("abc"));
    act(() => result.current.clearFilters());
    vi.advanceTimersByTime(500);

    expect(onParamsChange).toHaveBeenCalledTimes(1);
  });
});
