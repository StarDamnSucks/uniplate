import { act, renderHook, waitFor } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";

import { useCrudFormDialog } from "../use-crud-form-dialog";

interface Values {
  name: string;
}

function useTestDialog(
  submit: (values: Values) => Promise<boolean | void>,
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

    expect(submit).toHaveBeenCalledWith({ name: "demo" });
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
});
