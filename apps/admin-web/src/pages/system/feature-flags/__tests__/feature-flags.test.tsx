/**
 * @file 功能开关管理页面组件测试
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { itemAt } from "@test/array";
import { renderWithProviders } from "@test/utils";

import { FeatureFlagsTable } from "../_components/feature-flags-table";
import {
  createFeatureFlag,
  deleteFeatureFlag,
  updateFeatureFlag,
  type ListFeatureFlagParams,
  type SysFeatureFlag,
} from "@/services/feature-flag";

vi.mock("@/services/feature-flag", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/feature-flag")>();
  return {
    ...actual,
    createFeatureFlag: vi.fn(),
    updateFeatureFlag: vi.fn(),
    deleteFeatureFlag: vi.fn(),
  };
});

const mockFlags: SysFeatureFlag[] = [
  {
    id: "1",
    flagKey: "new-dashboard",
    description: "新版工作台灰度",
    enabled: true,
    rolloutPercent: 30,
    targetUserIds: ["1"],
    targetRoleIds: [],
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    flagKey: "dark-mode",
    description: "",
    enabled: false,
    rolloutPercent: 0,
    targetUserIds: [],
    targetRoleIds: ["2"],
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
];

describe("FeatureFlags Page Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    flags: mockFlags,
    total: 2,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListFeatureFlagParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/feature-flags");
  });

  it("应渲染卡片标题与开关列表", () => {
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);
    expect(screen.getByText("功能开关")).toBeInTheDocument();
    expect(screen.getByText("new-dashboard")).toBeInTheDocument();
    expect(screen.getByText("dark-mode")).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
    expect(screen.getByText("已开启")).toBeInTheDocument();
    expect(screen.getAllByText("已关闭").length).toBeGreaterThan(0);
  });

  it("空数据时渲染空状态", () => {
    renderWithProviders(
      <FeatureFlagsTable {...defaultProps} flags={[]} total={0} />,
    );
    expect(screen.getByText("功能开关")).toBeInTheDocument();
    expect(screen.getByText("暂无功能开关")).toBeInTheDocument();
  });

  it("点击新建应打开表单对话框", async () => {
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建功能开关"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    expect(screen.getByRole("textbox", { name: /开关标识/ })).toBeEnabled();
  });

  it("新建功能开关提交默认关闭的完整 payload", async () => {
    vi.mocked(createFeatureFlag).mockResolvedValue(itemAt(mockFlags, 0));
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建功能开关"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    await userEvent.type(
      screen.getByRole("textbox", { name: /开关标识/ }),
      "new-dashboard",
    );
    await userEvent.clear(screen.getByLabelText("灰度百分比"));
    await userEvent.type(screen.getByLabelText("灰度百分比"), "25");
    await userEvent.type(screen.getByLabelText("用户白名单"), "1, 2");
    await userEvent.type(screen.getByLabelText("角色白名单"), "3, 3, 4");
    await userEvent.type(screen.getByLabelText("说明"), "新版工作台");

    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(createFeatureFlag).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createFeatureFlag).mock.calls[0]?.[0]).toEqual({
      flagKey: "new-dashboard",
      description: "新版工作台",
      enabled: false,
      rolloutPercent: 25,
      targetUserIds: ["1", "2"],
      targetRoleIds: ["3", "4"],
    });
  });

  it("非法开关标识应提示校验错误且不提交", async () => {
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);
    await userEvent.click(screen.getByText("新建功能开关"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    await userEvent.type(
      screen.getByRole("textbox", { name: /开关标识/ }),
      "Bad Key",
    );
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText(/开关标识必须以小写字母开头/),
    ).toBeInTheDocument();
    expect(createFeatureFlag).not.toHaveBeenCalled();
  });

  it("编辑功能开关时标识只读，更新请求不包含 flagKey", async () => {
    vi.mocked(updateFeatureFlag).mockResolvedValue(itemAt(mockFlags, 0));
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);

    await userEvent.click(
      screen.getByRole("button", { name: "操作 new-dashboard" }),
    );
    await userEvent.click(await screen.findByText("编辑开关"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    expect(screen.getByRole("textbox", { name: /开关标识/ })).toBeDisabled();
    expect(screen.getByLabelText("用户白名单")).toHaveValue("1");

    await userEvent.clear(screen.getByLabelText("灰度百分比"));
    await userEvent.type(screen.getByLabelText("灰度百分比"), "50");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateFeatureFlag).toHaveBeenCalledTimes(1));
    const [flagId, payload] = itemAt(
      vi.mocked(updateFeatureFlag).mock.calls,
      0,
    );
    expect(flagId).toBe("1");
    expect(payload).toEqual({
      description: "新版工作台灰度",
      enabled: true,
      rolloutPercent: 50,
      targetUserIds: ["1"],
      targetRoleIds: [],
    });
    expect(payload).not.toHaveProperty("flagKey");
  });

  it("删除功能开关需二次确认后调用接口", async () => {
    vi.mocked(deleteFeatureFlag).mockResolvedValue({ success: true });
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);

    await userEvent.click(
      screen.getByRole("button", { name: "操作 new-dashboard" }),
    );
    await userEvent.click(await screen.findByText("删除开关"));

    const confirmDialog = await screen.findByRole("alertdialog", {
      name: "删除功能开关",
    });
    expect(confirmDialog).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(deleteFeatureFlag).toHaveBeenCalledWith("1"));
    await waitFor(() => expect(mockOnRefresh).toHaveBeenCalled());
  });

  it("搜索开关标识应触发参数变更", () => {
    vi.useFakeTimers();
    renderWithProviders(<FeatureFlagsTable {...defaultProps} />);

    const searchInputs = screen.getAllByPlaceholderText("搜索开关标识");
    fireEvent.change(itemAt(searchInputs, 0), { target: { value: "dash" } });

    vi.advanceTimersByTime(300);
    expect(mockOnParamsChange).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
