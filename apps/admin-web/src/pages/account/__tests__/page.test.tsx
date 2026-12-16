/**
 * @file 账户设置页测试
 *
 * 覆盖个人数据导出下载与注销账号后的本地会话清理。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import { broadcastLogout } from "@/lib/auth-channel";
import { deleteAccount, exportAccountData } from "@/services/auth";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";
import { mockCurrentUser } from "@test/utils";

import Page from "../page";

vi.mock("@/services/auth", () => ({
  exportAccountData: vi.fn(),
  deleteAccount: vi.fn(),
}));

vi.mock("@/lib/auth-channel", () => ({
  broadcastLogout: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const mockExport = vi.mocked(exportAccountData);
const mockDelete = vi.mocked(deleteAccount);

/** 渲染账户页并返回认证 store */
function renderPage() {
  const store = createAuthStore({
    accessToken: "token",
    user: {
      ...mockCurrentUser(),
      id: "1",
      username: "tester",
      nickname: "测试员",
      email: "t@example.com",
      roles: ["ops"],
      roleNames: ["运维"],
      permissions: ["*:*:*"],
    },
    permissions: ["*:*:*"],
    isReady: true,
  });

  render(
    <AuthStoreContext.Provider value={store}>
      <MemoryRouter initialEntries={["/account"]}>
        <Routes>
          <Route path="/account" element={<Page />} />
          <Route path="/auth/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </AuthStoreContext.Provider>,
  );

  return store;
}

describe("账户设置页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:mock"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  it("应展示当前账号资料", () => {
    renderPage();

    expect(screen.getByText("tester")).toBeInTheDocument();
    expect(screen.getByText("测试员")).toBeInTheDocument();
    expect(screen.getByText("运维")).toBeInTheDocument();
  });

  it("导出成功应下载 JSON 文件", async () => {
    mockExport.mockResolvedValue({
      exportedAt: "2026-01-01T00:00:00.000Z",
      formatVersion: 1,
      account: { id: "1" },
      roles: [],
      loginHistory: [],
      operationHistory: [],
      notice: "说明",
    } as never);
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "导出我的数据" }));

    await waitFor(() => expect(mockExport).toHaveBeenCalled());
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("个人数据已导出");
  });

  it("注销成功应清空会话并跳转登录页", async () => {
    mockDelete.mockResolvedValue({ success: true });
    const store = renderPage();

    await userEvent.click(screen.getByRole("button", { name: "注销账号" }));
    await userEvent.type(screen.getByLabelText("当前密码"), "Passw0rd!");
    await userEvent.click(screen.getByRole("button", { name: "确认注销" }));

    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("Passw0rd!"));
    expect(broadcastLogout).toHaveBeenCalled();
    expect(store.getState().accessToken).toBeNull();
    expect(await screen.findByText("登录页")).toBeInTheDocument();
  });
});
