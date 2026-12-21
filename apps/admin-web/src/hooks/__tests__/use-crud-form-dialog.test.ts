import { act, renderHook, waitFor } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";

import { useCrudFormDialog, type SubmitContext } from "../use-crud-form-dialog";

interface Values {
  name: string;
}

function useTestDialog(
  submit: (values: Values, context: SubmitContext) => Promise<boolean | void>,
  onSuccess = vi.fn(),
) {
  const form = useForm<Values>({ defaultValues: { name: "demo" } });
  const dialog = useCrudFormDialog({
    form,
    onSuccess,
    submit,
    errorMessage: "保存失败",
  });
  return { form, onSuccess, ...dialog };
}

describe("useCrudFormDialog", () => {
  it("保存成功后调用 onSuccess 并恢复 submitting", async () => {
    const submit = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTestDialog(submit));

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(submit).toHaveBeenCalledWith(
      { name: "demo" },
      { idempotencyKey: expect.any(String) },
    );
    expect(result.current.onSuccess).toHaveBeenCalledTimes(1);
    expect(result.current.submitting).toBe(false);
  });

  it("submit 返回 false 时不调用 onSuccess", async () => {
    const { result } = renderHook(() => useTestDialog(async () => false));

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(result.current.onSuccess).not.toHaveBeenCalled();
    expect(result.current.submitting).toBe(false);
  });

  it("重复提交只执行一次", async () => {
    let resolveSubmit: (() => void) | undefined;
    const submit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    const { result } = renderHook(() => useTestDialog(submit));

    let firstSubmit: Promise<void> | undefined;
    act(() => {
      firstSubmit = result.current.handleSubmit();
    });
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    act(() => {
      void result.current.handleSubmit();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(submit).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSubmit?.();
    });
    await firstSubmit;
    await waitFor(() => expect(result.current.submitting).toBe(false));
  });

  it("失败后重试同一表单内容应复用同一幂等键，成功后下次提交生成新键", async () => {
    const keys: string[] = [];
    const submit = vi.fn(async (_values: Values, context: SubmitContext) => {
      keys.push(context.idempotencyKey);
      if (keys.length === 1) throw new Error("网络中断");
    });
    const { result } = renderHook(() => useTestDialog(submit));

    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(result.current.onSuccess).not.toHaveBeenCalled();

    // 手动重试同一内容：沿用首次生成的幂等键
    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(result.current.onSuccess).toHaveBeenCalledTimes(1);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);

    // 上一次已成功；下一次逻辑提交属于新的创建请求，必须换新键
    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("失败后修改表单内容再提交应生成新的幂等键", async () => {
    const keys: string[] = [];
    const submit = vi.fn(async (_values: Values, context: SubmitContext) => {
      keys.push(context.idempotencyKey);
      if (keys.length === 1) throw new Error("网络中断");
    });
    const { result } = renderHook(() => useTestDialog(submit));

    await act(async () => {
      await result.current.handleSubmit();
    });
    act(() => {
      result.current.form.setValue("name", "changed");
    });
    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    expect(submit).toHaveBeenLastCalledWith(
      { name: "changed" },
      { idempotencyKey: keys[1] },
    );
  });

  it("提交返回 false 后重试同一内容仍复用幂等键", async () => {
    const keys: string[] = [];
    const submit = vi.fn(async (_values: Values, context: SubmitContext) => {
      keys.push(context.idempotencyKey);
      return keys.length === 1 ? false : undefined;
    });
    const { result } = renderHook(() => useTestDialog(submit));

    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(result.current.onSuccess).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(keys[1]).toBe(keys[0]);
    expect(result.current.onSuccess).toHaveBeenCalledTimes(1);
  });
});
