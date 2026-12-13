/**
 * @file 偏好设置 Store 测试
 *
 * 测试 createPreferencesStore：
 * - 默认值
 * - 主题模式 setter
 * - 自定义初始值
 */

import { describe, it, expect } from "vitest";
import { createPreferencesStore } from "../preferences/preferences-store";

describe("PreferencesStore", () => {
  it("默认值", () => {
    const store = createPreferencesStore();
    const state = store.getState();
    expect(state.themeMode).toBe("light");
    expect(state.resolvedThemeMode).toBe("light");
  });

  it("setThemeMode 更新主题模式", () => {
    const store = createPreferencesStore();
    store.getState().setThemeMode("dark");
    expect(store.getState().themeMode).toBe("dark");
  });

  it("支持自定义初始值", () => {
    const store = createPreferencesStore({ themeMode: "dark" });
    expect(store.getState().themeMode).toBe("dark");
  });
});
