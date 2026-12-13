/**
 * @file PreferencesStoreProvider 测试
 *
 * 覆盖 DOM 初始状态同步、偏好持久化与系统主题订阅。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PreferencesStoreProvider,
  usePreferencesStore,
} from "../preferences-provider";

const applyThemeMode = vi.hoisted(() =>
  vi.fn<() => "light" | "dark">(() => "light"),
);
const subscribeToSystemTheme = vi.hoisted(() =>
  vi.fn<(callback: () => void) => () => void>(() => vi.fn()),
);
const persistPreference = vi.hoisted(() => vi.fn());

vi.mock("@/lib/preferences/theme-utils", () => ({
  applyThemeMode,
  subscribeToSystemTheme,
}));

vi.mock("@/lib/preferences/preferences-storage", () => ({
  persistPreference,
}));

function Consumer() {
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const resolved = usePreferencesStore((s) => s.resolvedThemeMode);
  const setThemeMode = usePreferencesStore((s) => s.setThemeMode);

  return (
    <div>
      <span data-testid="mode">{themeMode}</span>
      <span data-testid="resolved">{resolved}</span>
      <button type="button" onClick={() => setThemeMode("dark")}>
        set-dark
      </button>
    </div>
  );
}

function renderProvider(themeMode: "light" | "dark" | "system" = "light") {
  return render(
    <PreferencesStoreProvider themeMode={themeMode}>
      <Consumer />
    </PreferencesStoreProvider>,
  );
}

describe("PreferencesStoreProvider", () => {
  beforeEach(() => {
    applyThemeMode.mockReset().mockReturnValue("light");
    subscribeToSystemTheme.mockReset().mockReturnValue(vi.fn());
    persistPreference.mockReset();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme-mode");
  });

  it("应从 DOM 读取偏好并标记已同步", () => {
    document.documentElement.setAttribute("data-theme-mode", "dark");
    document.documentElement.classList.add("dark");

    renderProvider("light");

    expect(screen.getByTestId("mode")).toHaveTextContent("dark");
    expect(applyThemeMode).toHaveBeenCalledWith("dark");
  });

  it("DOM 中的非法值应回退到初始状态", () => {
    document.documentElement.setAttribute("data-theme-mode", "bogus");

    renderProvider("light");

    expect(screen.getByTestId("mode")).toHaveTextContent("light");
  });

  it("切换主题应持久化 theme_mode", () => {
    renderProvider("light");

    fireEvent.click(screen.getByText("set-dark"));

    expect(persistPreference).toHaveBeenCalledWith("theme_mode", "dark");
  });

  it("system 模式应订阅系统主题变化", () => {
    document.documentElement.setAttribute("data-theme-mode", "system");
    renderProvider("system");

    expect(subscribeToSystemTheme).toHaveBeenCalledTimes(1);
    expect(applyThemeMode).toHaveBeenCalledWith("system");
  });

  it("系统主题变化时应更新 resolvedThemeMode", () => {
    let systemCallback: (() => void) | undefined;
    subscribeToSystemTheme.mockImplementation((callback: () => void) => {
      systemCallback = callback;
      return vi.fn();
    });
    applyThemeMode.mockReturnValueOnce("light").mockReturnValueOnce("dark");

    document.documentElement.setAttribute("data-theme-mode", "system");
    renderProvider("system");
    act(() => systemCallback?.());

    expect(screen.getByTestId("resolved")).toHaveTextContent("dark");
  });
});
