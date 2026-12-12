import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import { changePassword } from "@/services/auth";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";

import ChangePasswordPage from "../page";

vi.mock("@/services/auth", () => ({
  changePassword: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const mockChangePassword = vi.mocked(changePassword);

function renderPage() {
  const store = createAuthStore({
    accessToken: "token",
    isReady: true,
  });

  render(
    <AuthStoreContext.Provider value={store}>
      <MemoryRouter initialEntries={["/auth/change-password"]}>
        <Routes>
          <Route
            path="/auth/change-password"
            element={<ChangePasswordPage />}
          />
          <Route path="/auth/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </AuthStoreContext.Provider>,
  );

  return store;
}

describe("修改密码页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("提交成功后清除认证并跳转登录页", async () => {
    mockChangePassword.mockResolvedValue({ success: true });
    const store = renderPage();

    await userEvent.type(screen.getByLabelText("原密码"), "old-pass1");
    await userEvent.type(screen.getByLabelText("新密码"), "new-pass1");
    await userEvent.type(screen.getByLabelText("确认新密码"), "new-pass1");
    await userEvent.click(screen.getByRole("button", { name: "确认修改" }));

    await waitFor(() =>
      expect(mockChangePassword).toHaveBeenCalledWith({
        oldPassword: "old-pass1",
        newPassword: "new-pass1",
      }),
    );
    expect(toast.success).toHaveBeenCalled();
    expect(store.getState().accessToken).toBeNull();
    expect(await screen.findByText("登录页")).toBeInTheDocument();
  });

  it("提交失败时保留登录状态并提示错误", async () => {
    mockChangePassword.mockRejectedValue(new Error("fail"));
    const store = renderPage();

    await userEvent.type(screen.getByLabelText("原密码"), "old-pass1");
    await userEvent.type(screen.getByLabelText("新密码"), "new-pass1");
    await userEvent.type(screen.getByLabelText("确认新密码"), "new-pass1");
    await userEvent.click(screen.getByRole("button", { name: "确认修改" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(store.getState().accessToken).toBe("token");
  });
});
