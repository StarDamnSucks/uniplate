import { createStore } from "zustand/vanilla";
import type { UserInfo } from "@/services/auth";
import { hasPermission as checkPermission } from "@/lib/permissions";

export interface AuthState {
  /** Access Token */
  accessToken: string | null;
  /** 当前用户信息 */
  user: UserInfo | null;
  /** 用户权限列表 */
  permissions: string[];
  /** 是否已同步（防止闪烁） */
  isReady: boolean;
  /** 会话恢复成功但用户信息加载失败（降级状态） */
  isDegraded: boolean;
  /** 会话代际：clearAuth 时递增，异步回调写回前必须比对 */
  sessionEpoch: number;
}

export interface AuthActions {
  /** 设置 Access Token */
  setAccessToken: (token: string) => void;
  /** 仅在会话代际未变化时设置 Access Token；返回是否写入 */
  setAccessTokenIfCurrent: (epoch: number, token: string) => boolean;
  /** 设置用户信息 */
  setUser: (user: UserInfo) => void;
  /** 仅在会话代际未变化时设置用户信息；返回是否写入 */
  setUserIfCurrent: (epoch: number, user: UserInfo) => boolean;
  /** 标记已就绪（保留现有 accessToken，适用于 user info 获取失败时的降级） */
  setReady: () => void;
  /** 标记会话降级（保留 accessToken，但用户信息未加载） */
  markSessionDegraded: () => void;
  /** 仅在会话代际未变化时标记降级；返回是否写入 */
  markSessionDegradedIfCurrent: (epoch: number) => boolean;
  /** 清除认证状态（登出），并递增 sessionEpoch */
  clearAuth: () => void;
  /** 仅在会话代际未变化时清除认证状态；返回是否执行 */
  clearAuthIfCurrent: (epoch: number) => boolean;
  /** 读取当前会话代际（在异步流程开始时捕获，避免闭包中的旧值） */
  getSessionEpoch: () => number;
  /** 检查是否有某个权限 */
  hasPermission: (permission: string) => boolean;
}

export type AuthStore = AuthState & AuthActions;

/** 可覆盖的初始状态（仅数据字段，不含方法） */
type AuthInitialState = Pick<
  AuthState,
  | "accessToken"
  | "user"
  | "permissions"
  | "isReady"
  | "isDegraded"
  | "sessionEpoch"
>;

export const createAuthStore = (initialState?: Partial<AuthInitialState>) =>
  createStore<AuthStore>((set, get) => ({
    accessToken: null,
    user: null,
    permissions: [],
    isReady: false,
    isDegraded: false,
    sessionEpoch: 0,
    ...initialState,

    setAccessToken: (token) => set({ accessToken: token }),

    setAccessTokenIfCurrent: (epoch, token) => {
      if (get().sessionEpoch !== epoch) return false;
      set({ accessToken: token });
      return true;
    },

    setUser: (user) =>
      set({
        user,
        permissions: user.permissions,
        isReady: true,
        isDegraded: false,
      }),

    setUserIfCurrent: (epoch, user) => {
      if (get().sessionEpoch !== epoch) return false;
      set({
        user,
        permissions: user.permissions,
        isReady: true,
        isDegraded: false,
      });
      return true;
    },

    setReady: () => set({ isReady: true }),

    markSessionDegraded: () => set({ isReady: true, isDegraded: true }),

    markSessionDegradedIfCurrent: (epoch) => {
      if (get().sessionEpoch !== epoch) return false;
      set({ isReady: true, isDegraded: true });
      return true;
    },

    clearAuth: () =>
      set((state) => ({
        accessToken: null,
        user: null,
        permissions: [],
        isReady: true,
        isDegraded: false,
        sessionEpoch: state.sessionEpoch + 1,
      })),

    clearAuthIfCurrent: (epoch) => {
      if (get().sessionEpoch !== epoch) return false;
      get().clearAuth();
      return true;
    },

    getSessionEpoch: () => get().sessionEpoch,

    hasPermission: (permission) =>
      checkPermission(get().permissions, permission),
  }));
