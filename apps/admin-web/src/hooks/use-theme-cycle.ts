/**
 * @file 主题循环 Hook
 *
 * 统一登录页与侧栏的主题切换顺序与文案，持久化由 PreferencesProvider 负责。
 */
import { useCallback } from "react";

import { THEME_MODE_VALUES, type ThemeMode } from "@/lib/preferences/theme";
import { usePreferencesStore } from "@/stores/preferences/preferences-provider";

/** 主题模式中文名 */
export const THEME_LABELS: Record<ThemeMode, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

/** 主题循环：浅色 → 深色 → 跟随系统 */
export function useThemeCycle() {
  const themeMode = usePreferencesStore((state) => state.themeMode);
  const setThemeMode = usePreferencesStore((state) => state.setThemeMode);

  const cycleTheme = useCallback(() => {
    const currentIndex = THEME_MODE_VALUES.indexOf(themeMode);
    const nextIndex = (currentIndex + 1) % THEME_MODE_VALUES.length;
    const nextMode = THEME_MODE_VALUES[nextIndex];
    if (nextMode) setThemeMode(nextMode);
  }, [setThemeMode, themeMode]);

  return {
    themeMode,
    cycleTheme,
    label: THEME_LABELS[themeMode],
  };
}
