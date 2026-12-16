import { PERMISSIONS } from "@/config/permissions";

import { createAuthStore } from "../auth/auth-store";
import { mockCurrentUser } from "@test/utils";

describe("auth-store", () => {
  it("初始状态", () => {
    const store = createAuthStore();
    const state = store.getState();
    expect(state.accessToken).toBeNull();
    expect(state.user).toBeNull();
    expect(state.permissions).toEqual([]);
    expect(state.isReady).toBe(false);
  });

  it("setAccessToken 更新 token", () => {
    const store = createAuthStore();
    store.getState().setAccessToken("test-token");
    expect(store.getState().accessToken).toBe("test-token");
  });

  it("setUser 更新用户和权限", () => {
    const store = createAuthStore();
    const user = {
      ...mockCurrentUser(),
      id: "1",
      username: "admin",
      nickname: "管理员",
      roles: ["admin"],
      permissions: [PERMISSIONS.systemUserList],
    };
    store.getState().setUser(user);
    expect(store.getState().user).toEqual(user);
    expect(store.getState().permissions).toEqual(["system:user:list"]);
    expect(store.getState().isReady).toBe(true);
  });

  it("markSessionDegraded 保留 token 并标记降级", () => {
    const store = createAuthStore();
    store.getState().setAccessToken("kept-token");
    store.getState().markSessionDegraded();
    expect(store.getState().accessToken).toBe("kept-token");
    expect(store.getState().isReady).toBe(true);
    expect(store.getState().isDegraded).toBe(true);

    store.getState().setUser({
      ...mockCurrentUser(),
      id: "1",
      username: "a",
      nickname: "b",
      roles: [],
      permissions: ["p"],
    });
    expect(store.getState().isDegraded).toBe(false);
  });

  it("clearAuth 清除所有状态并递增会话代际", () => {
    const store = createAuthStore();
    store.getState().setAccessToken("token");
    store.getState().setUser({
      ...mockCurrentUser(),
      id: "1",
      username: "a",
      nickname: "b",
      roles: [],
      permissions: ["p"],
    });
    const epoch = store.getState().sessionEpoch;
    store.getState().clearAuth();
    expect(store.getState().accessToken).toBeNull();
    expect(store.getState().user).toBeNull();
    expect(store.getState().permissions).toEqual([]);
    expect(store.getState().isReady).toBe(true);
    expect(store.getState().sessionEpoch).toBe(epoch + 1);
  });

  it("会话代际变化后丢弃晚到的 token/user 写回", () => {
    const store = createAuthStore();
    const staleEpoch = store.getState().sessionEpoch;
    store.getState().clearAuth();

    expect(store.getState().setAccessTokenIfCurrent(staleEpoch, "late")).toBe(
      false,
    );
    expect(
      store.getState().setUserIfCurrent(staleEpoch, {
        ...mockCurrentUser(),
        id: "1",
        username: "a",
        nickname: "b",
        roles: [],
        permissions: ["p"],
      }),
    ).toBe(false);
    expect(store.getState().markSessionDegradedIfCurrent(staleEpoch)).toBe(
      false,
    );
    expect(store.getState().accessToken).toBeNull();
    expect(store.getState().user).toBeNull();
    expect(store.getState().isDegraded).toBe(false);
  });

  describe("hasPermission", () => {
    it("超级管理员 *:*:* 拥有所有权限", () => {
      const store = createAuthStore();
      store.getState().setUser({
        ...mockCurrentUser(),
        id: "1",
        username: "admin",
        nickname: "a",
        roles: [],
        permissions: ["*:*:*"],
      });
      expect(store.getState().hasPermission(PERMISSIONS.systemUserRemove)).toBe(
        true,
      );
    });

    it("精确匹配权限", () => {
      const store = createAuthStore();
      store.getState().setUser({
        ...mockCurrentUser(),
        id: "1",
        username: "u",
        nickname: "u",
        roles: [],
        permissions: [PERMISSIONS.systemUserList],
      });
      expect(store.getState().hasPermission(PERMISSIONS.systemUserList)).toBe(
        true,
      );
      expect(store.getState().hasPermission(PERMISSIONS.systemUserRemove)).toBe(
        false,
      );
    });
  });
});
