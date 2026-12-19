/**
 * @file 敏感信息展示组件测试
 *
 * 覆盖：
 * - 默认只展示掩码（服务端掩码 + 前端兜底掩码）
 * - 有权限时可展开，且明文来自服务端读取接口
 * - 读取失败时不展示明文
 * - 无权限时不提供展开入口
 * - 空值不提供展开入口
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { createAuthStore } from "@/stores/auth/auth-store";
import { revealSensitiveField } from "@/services/sensitive";
import { toast } from "sonner";
import { renderWithProviders } from "@test/utils";
import { SensitiveValue } from "../sensitive-value";

vi.mock("@/services/sensitive", () => ({
  revealSensitiveField: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

const allowedStore = () =>
  createAuthStore({
    accessToken: "token",
    permissions: ["system:user:list"],
    isReady: true,
  });

describe("SensitiveValue", () => {
  beforeEach(() => {
    vi.mocked(revealSensitiveField).mockReset();
    vi.mocked(revealSensitiveField).mockResolvedValue("13800138000");
    vi.mocked(toast.error).mockReset();
  });

  it("默认只展示掩码", () => {
    renderWithProviders(
      <SensitiveValue
        value="13800138000"
        kind="phone"
        scene="user-list"
        field="phoneNumber"
        targetId="1"
        permission="system:user:list"
      />,
      { authStore: allowedStore() },
    );

    expect(screen.getByText("138****8000")).toBeInTheDocument();
    expect(screen.queryByText("13800138000")).not.toBeInTheDocument();
  });

  it("已掩码的值不会二次变形", () => {
    renderWithProviders(
      <SensitiveValue
        value="192.168.*.*"
        kind="ip"
        scene="login-log"
        field="ipAddress"
        targetId="2"
        permission="system:user:list"
      />,
      { authStore: allowedStore() },
    );

    expect(screen.getByText("192.168.*.*")).toBeInTheDocument();
  });

  it("展开时从服务端读取明文，再次点击隐藏", async () => {
    vi.mocked(revealSensitiveField).mockResolvedValue("alice@example.com");
    const user = userEvent.setup();
    renderWithProviders(
      <SensitiveValue
        value="a***@example.com"
        kind="email"
        scene="user-list"
        field="email"
        targetId="1"
        permission="system:user:list"
      />,
      { authStore: allowedStore() },
    );

    const toggle = screen.getByRole("button", { name: "查看邮箱" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle);

    expect(revealSensitiveField).toHaveBeenCalledWith(
      "user-list",
      "1",
      "email",
    );
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "隐藏邮箱" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "隐藏邮箱" }));
    expect(screen.getByText("a***@example.com")).toBeInTheDocument();
    expect(revealSensitiveField).toHaveBeenCalledTimes(1);
  });

  it("读取失败时不展示明文并提示", async () => {
    const user = userEvent.setup();
    vi.mocked(revealSensitiveField).mockRejectedValue(new Error("boom"));

    renderWithProviders(
      <SensitiveValue
        value="192.168.*.*"
        kind="ip"
        scene="login-log"
        field="ipAddress"
        targetId="2"
        permission="system:user:list"
      />,
      { authStore: allowedStore() },
    );

    await user.click(screen.getByRole("button", { name: "查看IP 地址" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("无法获取完整信息，请稍后重试");
    });
    expect(screen.queryByText("192.168.1.10")).not.toBeInTheDocument();
    expect(screen.getByText("192.168.*.*")).toBeInTheDocument();
  });

  it("无权限时不提供展开入口", () => {
    renderWithProviders(
      <SensitiveValue
        value="alice@example.com"
        kind="email"
        scene="user-list"
        field="email"
        targetId="1"
        permission="system:user:list"
      />,
      {
        authStore: createAuthStore({
          accessToken: "token",
          permissions: [],
          isReady: true,
        }),
      },
    );

    expect(screen.getByText("a***@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("空值只展示占位符", () => {
    renderWithProviders(
      <SensitiveValue
        value={null}
        kind="phone"
        scene="user-list"
        field="phoneNumber"
        targetId="1"
        permission="system:user:list"
      />,
      { authStore: allowedStore() },
    );

    expect(screen.getByText("-")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
