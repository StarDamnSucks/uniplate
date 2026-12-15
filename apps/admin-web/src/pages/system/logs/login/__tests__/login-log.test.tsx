/**
 * @file 登录日志页面组件测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { renderWithProviders } from "@test/utils";

import { LoginLogTable } from "../_components/login-log-table";
import type { ListLoginLogParams, LoginLog } from "@/services/log";

const mockLogs: LoginLog[] = [
  {
    id: "1",
    username: "admin",
    ipaddr: "192.168.1.1",
    loginLocation: "内网本地",
    browser: "Chrome 120",
    os: "Windows 10",
    status: 1,
    msg: "登录成功",
    loginTime: "2026-07-01T09:00:00.000Z",
  },
];

describe("LoginLogTable Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    logs: mockLogs,
    total: 1,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListLoginLogParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/logs/login");
  });

  it("应渲染页面标题和描述", () => {
    renderWithProviders(<LoginLogTable {...defaultProps} />);
    expect(screen.getByText("登录日志")).toBeInTheDocument();
  });

  it("应渲染登录日志列表", () => {
    renderWithProviders(<LoginLogTable {...defaultProps} />);
    expect(screen.getByText("admin")).toBeInTheDocument();
    // IP 默认掩码展示，不直接暴露明文
    expect(screen.getByText("192.168.*.*")).toBeInTheDocument();
    expect(screen.queryByText("192.168.1.1")).not.toBeInTheDocument();
    for (const header of [
      "用户名",
      "IP 地址",
      "登录地点",
      "浏览器",
      "系统",
      "状态",
      "消息",
      "登录时间",
    ]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
  });

  it("空数据时应正确渲染", () => {
    renderWithProviders(
      <LoginLogTable {...defaultProps} logs={[]} total={0} />,
    );
    expect(screen.getByText("登录日志")).toBeInTheDocument();
  });
});
