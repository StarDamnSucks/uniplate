import { describe, expect, it } from "vitest";

import { getErrorMessage } from "../api-error";

function axiosError(status: number, message: string) {
  return {
    isAxiosError: true,
    response: { status, data: { message } },
  };
}

describe("getErrorMessage", () => {
  it("5xx 错误不应把服务端内部信息暴露给用户", () => {
    const message =
      "Invalid `this.prisma.sysUser.findFirst()` invocation: column does not exist";

    expect(getErrorMessage(axiosError(500, message), "登录失败，请重试")).toBe(
      "登录失败，请重试",
    );
  });

  it("4xx 错误应保留后端提示", () => {
    expect(
      getErrorMessage(axiosError(401, "用户名或密码错误"), "登录失败"),
    ).toBe("用户名或密码错误");
  });

  it("普通 Error 应保留业务提示（如 2xx + code!=0）", () => {
    expect(getErrorMessage(new Error("会话刷新繁忙"), "操作失败")).toBe(
      "会话刷新繁忙",
    );
  });

  it("空 message 的 Error 应使用兜底文案", () => {
    expect(getErrorMessage(new Error(""), "操作失败")).toBe("操作失败");
  });
});
