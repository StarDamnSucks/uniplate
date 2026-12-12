/**
 * @file 操作日志页面组件测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderWithProviders } from "@test/utils";

import { OperationLogTable } from "../_components/operation-log-table";
import { getOperationLogDetail } from "@/services/log";
import type { ListOperationLogParams, OperationLog } from "@/services/log";

vi.mock("@/services/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/log")>();
  return {
    ...actual,
    getOperationLogDetail: vi.fn(),
  };
});

const mockLogs: OperationLog[] = [
  {
    id: "1",
    title: "用户管理",
    businessType: 1,
    method: "com.example.UserController.list",
    requestMethod: "GET",
    operatorType: 1,
    operName: "admin",
    deptName: "总公司",
    operUrl: "/api/sys-users",
    operIp: "127.0.0.1",
    operLocation: "内网本地",
    operParam: "",
    jsonResult: "success",
    status: 1,
    operTime: "2026-07-01T10:00:00.000Z",
    costTime: 45,
  },
];

describe("OperationLogTable Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    logs: mockLogs,
    total: 1,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListOperationLogParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOperationLogDetail).mockReset();
    window.history.pushState({}, "", "/system/logs/operation");
  });

  it("应渲染页面标题和描述", () => {
    renderWithProviders(<OperationLogTable {...defaultProps} />);
    expect(screen.getByText("操作日志")).toBeInTheDocument();
  });

  it("应渲染日志列表数据", () => {
    renderWithProviders(<OperationLogTable {...defaultProps} />);
    expect(screen.getByText("admin")).toBeInTheDocument();
    expect(screen.getByText("用户管理")).toBeInTheDocument();
    for (const header of [
      "标题",
      "操作人",
      "业务类型",
      "状态",
      "操作时间",
      "耗时",
    ]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
  });

  it("空数据时应正确渲染", () => {
    renderWithProviders(
      <OperationLogTable {...defaultProps} logs={[]} total={0} />,
    );
    expect(screen.getByText("操作日志")).toBeInTheDocument();
  });

  it("点击详情后应异步加载完整日志", async () => {
    let resolveDetail!: (value: OperationLog) => void;
    vi.mocked(getOperationLogDetail).mockReturnValue(
      new Promise<OperationLog>((resolve) => {
        resolveDetail = resolve;
      }),
    );

    renderWithProviders(<OperationLogTable {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: "查看日志详情" }));

    expect(screen.getByRole("dialog")).toHaveTextContent("操作日志详情");
    expect(screen.getByText("正在加载详情...")).toBeInTheDocument();

    await waitFor(() =>
      expect(getOperationLogDetail).toHaveBeenCalledWith(
        "1",
        expect.any(AbortSignal),
      ),
    );

    resolveDetail({
      ...mockLogs[0],
      operParam: '{"username":"admin"}',
      jsonResult: '{"code":0}',
      errorMsg: "boom",
    });

    expect(await screen.findByText('{"username":"admin"}')).toBeInTheDocument();
    expect(screen.getByText('{"code":0}')).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.queryByText("正在加载详情...")).not.toBeInTheDocument();
  });

  it("快速切换日志时旧详情不应覆盖新详情", async () => {
    const secondLog: OperationLog = {
      ...mockLogs[0],
      id: "2",
      title: "角色管理",
    };
    let resolveFirst!: (value: OperationLog) => void;
    let resolveSecond!: (value: OperationLog) => void;
    vi.mocked(getOperationLogDetail).mockImplementation(
      (id) =>
        new Promise<OperationLog>((resolve) => {
          if (id === "1") resolveFirst = resolve;
          else resolveSecond = resolve;
        }),
    );

    renderWithProviders(
      <OperationLogTable
        {...defaultProps}
        logs={mockLogs.concat(secondLog)}
        total={2}
      />,
    );

    const detailButtons = screen.getAllByRole("button", {
      name: "查看日志详情",
    });
    fireEvent.click(detailButtons[0]);
    fireEvent.click(detailButtons[1]);

    resolveFirst({ ...mockLogs[0], operParam: "A-param" });
    resolveSecond({ ...secondLog, operParam: "B-param" });

    expect(await screen.findByText("B-param")).toBeInTheDocument();
    expect(screen.queryByText("A-param")).not.toBeInTheDocument();
  });

  it("详情加载失败时只渲染错误与重试，不渲染半截摘要", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getOperationLogDetail).mockRejectedValue(new Error("network"));

    try {
      renderWithProviders(<OperationLogTable {...defaultProps} />);
      fireEvent.click(screen.getByRole("button", { name: "查看日志详情" }));

      await waitFor(() => expect(getOperationLogDetail).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.queryByText("正在加载详情...")).not.toBeInTheDocument(),
      );

      const dialog = screen.getByRole("dialog");
      expect(dialog).toBeInTheDocument();
      expect(screen.getByText("操作日志详情")).toBeInTheDocument();
      // 失败态不再渲染列表里的旧摘要：缺大字段时会让用户误判「日志没有参数」
      expect(within(dialog).queryByText("用户管理")).not.toBeInTheDocument();
      expect(within(dialog).getByRole("alert")).toBeInTheDocument();
      expect(
        within(dialog).getByRole("button", { name: "重试" }),
      ).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("详情加载失败后点击重试应重新拉取", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getOperationLogDetail)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ ...mockLogs[0], operParam: "retried-param" });

    try {
      renderWithProviders(<OperationLogTable {...defaultProps} />);
      fireEvent.click(screen.getByRole("button", { name: "查看日志详情" }));

      const retryButton = await screen.findByRole("button", { name: "重试" });
      fireEvent.click(retryButton);

      expect(await screen.findByText("retried-param")).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
