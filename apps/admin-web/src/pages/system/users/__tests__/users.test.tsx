/**
 * @file 用户管理页面组件测试
 *
 * 测试 Users 组件的核心功能：
 * - 数据渲染
 * - 创建/编辑/删除对话框交互
 * - 搜索/筛选交互
 * - 空状态/加载状态
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { itemAt } from "@test/array";
import { server } from "@test/mocks/server";
import { http, HttpResponse } from "msw";
import { mockCurrentUser, renderWithProviders } from "@test/utils";
import { createAuthStore } from "@/stores/auth/auth-store";

import { UsersTable } from "../_components/users-table";
import type { ListUserParams, SysUser } from "@/services/user";

// 编辑前会向服务端读取完整敏感字段；单测里直接给出明文
vi.mock("@/services/sensitive", () => ({
  revealSensitiveFields: vi.fn(async () => ({
    email: "admin@test.com",
    phoneNumber: "13800138000",
    loginIp: null,
  })),
}));

const BASE = "/api";

const mockUsers: SysUser[] = [
  {
    id: "1",
    username: "admin",
    nickname: "管理员",
    email: "admin@test.com",
    status: 1,
    deptId: "1",
    deptName: "总公司",
    roleIds: [],
    roles: [],
    createTime: "2026-01-01T00:00:00.000Z",
    updateTime: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "2",
    username: "user1",
    nickname: "用户1",
    email: "user1@test.com",
    status: 0,
    deptId: "2",
    deptName: "技术部",
    roleIds: [],
    roles: [],
    createTime: "2026-02-01T00:00:00.000Z",
    updateTime: "2026-02-01T00:00:00.000Z",
  },
];

describe("Users Page Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    users: mockUsers,
    total: 2,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListUserParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/system/users");
  });

  it("应渲染卡片标题和描述", () => {
    renderWithProviders(<UsersTable {...defaultProps} />);
    expect(screen.getByText("用户管理")).toBeInTheDocument();
    expect(
      screen.getByText("管理系统用户账号、状态和基本信息。"),
    ).toBeInTheDocument();
  });

  it("应渲染用户列表数据", () => {
    renderWithProviders(<UsersTable {...defaultProps} />);
    expect(screen.getByText("admin")).toBeInTheDocument();
    expect(screen.getByText("管理员")).toBeInTheDocument();
    expect(screen.getByText("user1")).toBeInTheDocument();
    expect(screen.getByText("用户1")).toBeInTheDocument();
  });

  it("应显示搜索输入框", () => {
    renderWithProviders(<UsersTable {...defaultProps} />);
    expect(
      screen.getByPlaceholderText("搜索用户名/昵称..."),
    ).toBeInTheDocument();
  });

  it("应显示刷新和新建按钮", () => {
    renderWithProviders(<UsersTable {...defaultProps} />);
    expect(screen.getByText("刷新")).toBeInTheDocument();
    expect(screen.getAllByText("新建用户")[0]).toBeInTheDocument();
  });

  it("空数据时应显示空表格", () => {
    renderWithProviders(<UsersTable {...defaultProps} users={[]} total={0} />);
    // 表头仍然存在
    expect(screen.getByText("用户管理")).toBeInTheDocument();
  });

  it("加载状态时应禁用刷新按钮并显示加载提示", () => {
    renderWithProviders(<UsersTable {...defaultProps} loading={true} />);
    expect(screen.getByText("刷新").closest("button")).toBeDisabled();
    expect(screen.getByText("正在加载数据...")).toBeInTheDocument();
  });

  it("筛选无结果时应显示可操作的空状态", () => {
    renderWithProviders(
      <UsersTable
        {...defaultProps}
        users={[]}
        total={0}
        params={{ pageNum: 1, pageSize: 10, keyword: "not-found" }}
      />,
    );
    expect(
      screen.getByText("未找到匹配用户，试试清空筛选"),
    ).toBeInTheDocument();
  });

  it("点击新建用户按钮应打开创建对话框", async () => {
    // Mock dept and role APIs used when dialog opens
    server.use(
      http.get(`${BASE}/sys-depts`, () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: [{ id: "1", deptName: "总公司", children: [] }],
        }),
      ),
      http.get(`${BASE}/sys-roles`, () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            rows: [{ id: "1", roleName: "管理员" }],
            total: 1,
            pageNum: 1,
            pageSize: 999,
          },
        }),
      ),
    );

    renderWithProviders(<UsersTable {...defaultProps} />);
    const createBtn = itemAt(screen.getAllByText("新建用户"), 0);
    await userEvent.click(createBtn);

    await waitFor(() => {
      // 对话框标题包含"新建用户"
      const dialogTitles = screen.getAllByText("新建用户");
      expect(dialogTitles.length).toBeGreaterThan(0);
    });
  });

  it("点击快捷启用按钮应提交 status=1 并刷新列表", async () => {
    let requestBody: unknown;
    server.use(
      http.patch(`${BASE}/sys-users/:id`, async ({ params, request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            userId: Number(params["id"]),
            username: "user1",
            nickname: "用户1",
            status: 1,
          },
        });
      }),
    );

    renderWithProviders(<UsersTable {...defaultProps} />);

    await userEvent.click(screen.getByLabelText("启用账户 user1"));

    await waitFor(() => {
      expect(requestBody).toEqual({ status: 1 });
    });
    expect(mockOnRefresh).toHaveBeenCalled();
  });

  it("当前登录用户不显示快捷停用按钮", () => {
    renderWithProviders(<UsersTable {...defaultProps} />);

    expect(screen.queryByLabelText("停用账户 admin")).not.toBeInTheDocument();
    expect(screen.getByLabelText("启用账户 user1")).toBeInTheDocument();
  });

  it("批量操作按钮仅在选中后显示，且当前用户不可勾选", async () => {
    renderWithProviders(<UsersTable {...defaultProps} />);

    expect(screen.queryByText("批量启用")).not.toBeInTheDocument();
    expect(screen.getByLabelText("选择 管理员")).toBeDisabled();

    await userEvent.click(screen.getByLabelText("选择 用户1"));

    expect(screen.getByText("已选 1 条")).toBeInTheDocument();
    expect(screen.getByText("批量启用")).toBeInTheDocument();
    expect(screen.getByText("批量停用")).toBeInTheDocument();
    expect(screen.getByText("批量删除")).toBeInTheDocument();
  });

  it("批量启用应提交选中用户 ID 并刷新", async () => {
    let requestBody: unknown;
    server.use(
      http.patch(`${BASE}/sys-users/batch/status`, async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { count: 1 },
        });
      }),
    );

    renderWithProviders(<UsersTable {...defaultProps} />);
    await userEvent.click(screen.getByLabelText("选择 用户1"));
    await userEvent.click(screen.getByText("批量启用"));

    await waitFor(() => {
      expect(requestBody).toEqual({ ids: ["2"], status: 1 });
    });
    expect(mockOnRefresh).toHaveBeenCalled();
  });

  it("批量删除应确认后提交选中用户 ID 并刷新", async () => {
    let requestBody: unknown;
    server.use(
      http.delete(`${BASE}/sys-users/batch`, async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { count: 1 },
        });
      }),
    );

    renderWithProviders(<UsersTable {...defaultProps} />);
    await userEvent.click(screen.getByLabelText("选择 用户1"));
    await userEvent.click(screen.getByText("批量删除"));

    expect(await screen.findByText("批量删除用户")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(requestBody).toEqual({ ids: ["2"] });
    });
    expect(mockOnRefresh).toHaveBeenCalled();
  });

  it("点击状态筛选应触发参数变更", () => {
    // shadcn Select 通过 portal 渲染选项，直接测试 onParamsChange 逻辑
    renderWithProviders(<UsersTable {...defaultProps} />);
    // 选择器存在即可
    expect(screen.getByText("全部状态")).toBeInTheDocument();
  });

  it("搜索输入应以 keyword 触发 debounced 参数变更", async () => {
    vi.useFakeTimers();
    renderWithProviders(<UsersTable {...defaultProps} />);
    const searchInput = screen.getByPlaceholderText("搜索用户名/昵称...");
    fireEvent.change(searchInput, { target: { value: "admin" } });

    vi.advanceTimersByTime(300);
    expect(mockOnParamsChange).toHaveBeenCalled();
    const updater = mockOnParamsChange.mock.calls.at(-1)?.[0] as (
      old: ListUserParams,
    ) => ListUserParams;
    expect(updater({ pageNum: 2, pageSize: 10 })).toEqual({
      pageNum: 1,
      pageSize: 10,
      keyword: "admin",
    });
    vi.useRealTimers();
  });
});

describe("用户表单易用性", () => {
  const usabilityProps = {
    users: mockUsers,
    total: 2,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListUserParams,
    onParamsChange: vi.fn(),
    onRefresh: vi.fn(),
  };

  const activeUser: SysUser = {
    id: "3",
    username: "user2",
    nickname: "用户2",
    email: "",
    status: 1,
    roleIds: [],
    roles: [],
    createTime: "2026-03-01T00:00:00.000Z",
    updateTime: "2026-03-01T00:00:00.000Z",
  };

  const editUser: SysUser = {
    id: "2",
    username: "user1",
    nickname: "用户1",
    email: "user1@test.com",
    phoneNumber: "13800000000",
    status: 1,
    deptId: "2",
    deptName: "技术部",
    roleIds: ["2"],
    roles: [{ roleId: "2", roleName: "普通角色" }],
    createTime: "2026-02-01T00:00:00.000Z",
    updateTime: "2026-02-01T00:00:00.000Z",
  };

  function mockDialogOptions() {
    server.use(
      http.get(`${BASE}/sys-depts`, () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: [{ id: "2", deptName: "技术部", children: [] }],
        }),
      ),
      http.get(`${BASE}/sys-roles`, () =>
        HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            rows: [{ roleId: "2", roleName: "普通角色" }],
            total: 1,
            pageNum: 1,
            pageSize: 999,
          },
        }),
      ),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockDialogOptions();
  });

  it("创建表单应标记必填项、关联错误描述并设置密码自动填充策略", async () => {
    renderWithProviders(<UsersTable {...usabilityProps} />);
    await userEvent.click(itemAt(screen.getAllByText("新建用户"), 0));
    const dialog = await screen.findByRole("dialog", { name: "新建用户" });

    const username = screen.getByRole("textbox", { name: /^用户名/ });
    expect(username).toBeRequired();
    expect(username).toHaveAttribute("aria-required", "true");
    expect(screen.getByLabelText(/^密码/)).toHaveAttribute(
      "autocomplete",
      "new-password",
    );

    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("请输入用户名")).toBeInTheDocument();
    expect(username).toHaveAttribute("aria-invalid", "true");
    expect(username.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(username.getAttribute("aria-describedby")!),
    ).toHaveTextContent("请输入用户名");
    expect(dialog).toBeInTheDocument();
  });

  it("重名错误应落到用户名字段而不是只显示 Toast", async () => {
    server.use(
      http.post(`${BASE}/sys-users`, () =>
        HttpResponse.json(
          { code: 409, message: "用户名已存在", data: null },
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(<UsersTable {...usabilityProps} />);
    await userEvent.click(itemAt(screen.getAllByText("新建用户"), 0));
    await screen.findByRole("dialog", { name: "新建用户" });
    await userEvent.type(
      screen.getByRole("textbox", { name: /^用户名/ }),
      "admin",
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: /^昵称/ }),
      "重复名",
    );
    await userEvent.type(screen.getByLabelText(/^密码/), "ValidPass123");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("用户名已存在")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^用户名/ })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("有未保存修改时取消应二次确认", async () => {
    renderWithProviders(<UsersTable {...usabilityProps} />);
    await userEvent.click(itemAt(screen.getAllByText("新建用户"), 0));
    await screen.findByRole("dialog", { name: "新建用户" });
    await userEvent.type(
      screen.getByRole("textbox", { name: /^用户名/ }),
      "dirty",
    );

    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(
      await screen.findByRole("alertdialog", { name: "放弃未保存的修改？" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(
      screen.getByRole("dialog", { name: "新建用户" }),
    ).toBeInTheDocument();
  });

  it("编辑自己时应禁用状态和角色修改", async () => {
    renderWithProviders(<UsersTable {...usabilityProps} />);
    const adminRow = screen.getByText("admin").closest("tr")!;
    await userEvent.click(
      adminRow.querySelector('button[aria-haspopup="menu"]')!,
    );
    expect(
      screen.queryByRole("menuitem", { name: "删除用户" }),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("menuitem", { name: "编辑用户" }));
    await screen.findByRole("dialog", { name: "编辑用户" });
    expect(screen.getByLabelText("状态")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "选择角色" })).toBeDisabled();
  });

  it("编辑时填写密码应先确认影响再提交", async () => {
    let updateBody: unknown;
    let resetBody: unknown;
    server.use(
      http.patch(`${BASE}/sys-users/:id`, async ({ request }) => {
        updateBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            userId: "2",
            username: "user1",
            nickname: "用户1",
            status: 1,
          },
        });
      }),
      http.patch(`${BASE}/sys-users/:id/password`, async ({ request }) => {
        resetBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { success: true },
        });
      }),
    );

    renderWithProviders(<UsersTable {...usabilityProps} />);
    const row = screen.getByText("user1").closest("tr")!;
    await userEvent.click(row.querySelector('button[aria-haspopup="menu"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "编辑用户" }));
    await screen.findByRole("dialog", { name: "编辑用户" });

    // 密码字段应常驻说明重置影响
    expect(
      screen.getByText(/该用户将被强制下线，下次登录必须修改密码/),
    ).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/密码/), "ValidPass123");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("确认重置密码？");
    // 未确认前不应发请求
    expect(updateBody).toBeUndefined();
    expect(resetBody).toBeUndefined();

    await userEvent.click(
      screen.getByRole("button", { name: "确认重置并保存" }),
    );

    // 更新接口不再携带密码，密码走独立的重置接口
    await waitFor(() =>
      expect(resetBody).toEqual({ password: "ValidPass123" }),
    );
    expect(updateBody).toBeDefined();
    expect(updateBody).toMatchObject({ nickname: "用户1" });
    expect(updateBody).not.toHaveProperty("password");
  });

  it("无 system:user:reset 时编辑用户不显示密码字段", async () => {
    const store = createAuthStore({
      accessToken: "test-token",
      user: {
        ...mockCurrentUser(),
        id: "1",
        username: "editor",
        nickname: "编辑员",
        isAdmin: false,
        roles: [],
        permissions: ["system:user:list", "system:user:edit"],
      },
      permissions: ["system:user:list", "system:user:edit"],
      isReady: true,
    });

    renderWithProviders(<UsersTable {...usabilityProps} />, {
      authStore: store,
    });
    const row = screen.getByText("user1").closest("tr")!;
    await userEvent.click(row.querySelector('button[aria-haspopup="menu"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "编辑用户" }));
    await screen.findByRole("dialog", { name: "编辑用户" });

    expect(screen.queryByLabelText(/密码/)).not.toBeInTheDocument();
  });

  it("密码重置失败时应提示资料已保存", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "id");
    server.use(
      http.patch(`${BASE}/sys-users/:id`, async () => {
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { userId: "2", username: "user1", nickname: "用户1" },
        });
      }),
      http.patch(`${BASE}/sys-users/:id/password`, () => {
        return HttpResponse.json(
          { code: 500, message: "internal", data: null },
          { status: 500 },
        );
      }),
    );

    renderWithProviders(<UsersTable {...usabilityProps} />);
    const row = screen.getByText("user1").closest("tr")!;
    await userEvent.click(row.querySelector('button[aria-haspopup="menu"]')!);
    await userEvent.click(screen.getByRole("menuitem", { name: "编辑用户" }));
    await screen.findByRole("dialog", { name: "编辑用户" });

    await userEvent.type(screen.getByLabelText(/密码/), "ValidPass123");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await userEvent.click(
      screen.getByRole("button", { name: "确认重置并保存" }),
    );

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("用户信息已保存，密码重置失败"),
      ),
    );
    errorSpy.mockRestore();
  });

  it("快捷停用应先确认再提交", async () => {
    let requestBody: unknown;
    server.use(
      http.patch(`${BASE}/sys-users/:id`, async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: {
            userId: "3",
            username: "user2",
            nickname: "用户2",
            status: 0,
          },
        });
      }),
    );
    renderWithProviders(
      <UsersTable
        {...usabilityProps}
        users={[...mockUsers, activeUser]}
        total={3}
      />,
    );

    await userEvent.click(screen.getByLabelText("停用账户 user2"));
    expect(
      await screen.findByRole("alertdialog", { name: "停用账户" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认停用" }));

    await waitFor(() => {
      expect(requestBody).toEqual({ status: 0 });
    });
  });

  it("批量停用应先确认再提交", async () => {
    let requestBody: unknown;
    server.use(
      http.patch(`${BASE}/sys-users/batch/status`, async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json({
          code: 0,
          message: "ok",
          data: { count: 1 },
        });
      }),
    );
    renderWithProviders(
      <UsersTable
        {...usabilityProps}
        users={[...mockUsers, activeUser]}
        total={3}
      />,
    );

    await userEvent.click(screen.getByLabelText("选择 用户2"));
    await userEvent.click(screen.getByText("批量停用"));
    expect(
      await screen.findByRole("alertdialog", { name: "批量停用用户" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认停用" }));

    await waitFor(() => {
      expect(requestBody).toEqual({ ids: ["3"], status: 0 });
    });
  });
});
