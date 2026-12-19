/**
 * @file 服务端字段错误回填单元测试
 */
import { describe, expect, it, vi } from "vitest";
import type { UseFormReturn } from "react-hook-form";

import { itemAt } from "@test/array";
import { applyServerFieldError } from "../form-server-errors";

interface FormValues {
  username: string;
  deptId: string;
}

/** 只关心 setError 的最小表单替身 */
function mockForm() {
  const setError = vi.fn();
  return {
    form: { setError } as unknown as UseFormReturn<FormValues>,
    setError,
  };
}

describe("applyServerFieldError", () => {
  it("命中规则时应把错误写到对应字段并聚焦", () => {
    const { form, setError } = mockForm();

    const hit = applyServerFieldError(form, "用户名已存在", [
      { pattern: /用户名已存在/, field: "username" },
      { pattern: /部门/, field: "deptId" },
    ]);

    expect(hit).toBe(true);
    expect(setError).toHaveBeenCalledWith(
      "username",
      { type: "server", message: "用户名已存在" },
      { shouldFocus: true },
    );
    expect(setError).toHaveBeenCalledTimes(1);
  });

  it("按规则顺序只命中第一条", () => {
    const { form, setError } = mockForm();

    applyServerFieldError(form, "部门不存在", [
      { pattern: /部门/, field: "deptId" },
      { pattern: /不存在/, field: "username" },
    ]);

    expect(setError).toHaveBeenCalledTimes(1);
    expect(itemAt(setError.mock.calls, 0)[0]).toBe("deptId");
  });

  it("规则可覆盖展示文案", () => {
    const { form, setError } = mockForm();

    applyServerFieldError(form, "部门不存在", [
      { pattern: /部门不存在/, field: "deptId", message: "请选择有效部门" },
    ]);

    expect(setError).toHaveBeenCalledWith(
      "deptId",
      { type: "server", message: "请选择有效部门" },
      { shouldFocus: true },
    );
  });

  it("未命中或空消息时不写错误", () => {
    const { form, setError } = mockForm();

    expect(
      applyServerFieldError(form, "服务器内部错误", [
        { pattern: /用户名已存在/, field: "username" },
      ]),
    ).toBe(false);
    expect(applyServerFieldError(form, "", [])).toBe(false);
    expect(setError).not.toHaveBeenCalled();
  });
});
