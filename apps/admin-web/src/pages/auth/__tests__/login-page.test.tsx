/**
 * @file 登录页测试
 *
 * 验收要求：登录页可直接访问隐私政策，并说明登录即同意。
 */

import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@test/utils";
import LoginPage from "../login/page";

describe("LoginPage", () => {
  it("应提供隐私政策链接与同意提示", () => {
    renderWithProviders(<LoginPage />);

    const link = screen.getByRole("link", { name: "《隐私政策》" });
    expect(link).toHaveAttribute("href", "/privacy");
    expect(screen.getByText(/登录即表示您同意/)).toBeInTheDocument();
  });
});
