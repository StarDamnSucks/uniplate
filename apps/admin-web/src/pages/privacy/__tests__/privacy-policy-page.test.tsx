/**
 * @file 隐私政策页测试
 *
 * 断言版本号、字段用途表与第三方共享说明都渲染出来，
 * 防止政策页漏掉验收要求的关键内容。
 */

import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import {
  PRIVACY_POLICY_UPDATED_AT,
  PRIVACY_POLICY_VERSION,
} from "@uniplate/contracts/client";
import { renderWithProviders } from "@test/utils";
import PrivacyPolicyPage from "../page";

// 主题切换依赖 PreferencesStoreProvider；本测试只关心政策内容。
vi.mock("@/components/theme-toggle", () => ({
  ThemeToggle: () => null,
}));

describe("PrivacyPolicyPage", () => {
  it("应展示政策版本与更新日期", () => {
    renderWithProviders(<PrivacyPolicyPage />);

    expect(
      screen.getByRole("heading", { name: "隐私政策" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `版本 ${PRIVACY_POLICY_VERSION} · 更新于 ${PRIVACY_POLICY_UPDATED_AT}`,
      ),
    ).toBeInTheDocument();
  });

  it("应逐字段列出用途、保留期与共享情况", () => {
    renderWithProviders(<PrivacyPolicyPage />);

    expect(screen.getByText("登录日志")).toBeInTheDocument();
    expect(screen.getByText("隐私同意记录")).toBeInTheDocument();
    // 登录日志与操作日志使用同一保留期说明
    expect(
      screen.getAllByText(/在线日志默认 180 天（LOG_RETENTION_DAYS）/),
    ).toHaveLength(2);
  });

  it("应说明 IP 归属地查询等第三方共享", () => {
    renderWithProviders(<PrivacyPolicyPage />);

    expect(
      screen.getByText(/公网登录会把客户端\s*IP 地址发送给该服务/),
    ).toBeInTheDocument();
    expect(screen.getByText(/不会出售个人信息/)).toBeInTheDocument();
  });
});
