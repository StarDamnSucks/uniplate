import { afterEach, describe, expect, it, vi } from "vitest";

import { itemAt } from "@test/array";
import {
  applyThemeMode,
  resolveThemeMode,
  subscribeToSystemTheme,
} from "../theme-utils";

function stubMatchMedia(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mediaQueryList = {
    matches,
    addEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
    ),
    removeEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
    ),
  };

  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mediaQueryList),
  );

  return { mediaQueryList, listeners };
}

describe("theme-utils", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-theme-mode");
    document.documentElement.classList.remove("dark", "disable-transitions");
    document.documentElement.style.colorScheme = "";
  });

  describe("resolveThemeMode", () => {
    it("系统模式在深色偏好下返回 dark", () => {
      stubMatchMedia(true);
      expect(resolveThemeMode("system")).toBe("dark");
    });

    it("系统模式在浅色偏好下返回 light", () => {
      stubMatchMedia(false);
      expect(resolveThemeMode("system")).toBe("light");
    });

    it("显式模式直接返回对应值", () => {
      stubMatchMedia(true);
      expect(resolveThemeMode("light")).toBe("light");
      expect(resolveThemeMode("dark")).toBe("dark");
    });

    it("缺少 matchMedia 时系统模式默认 light", () => {
      vi.stubGlobal("matchMedia", undefined);
      expect(resolveThemeMode("system")).toBe("light");
    });
  });

  describe("applyThemeMode", () => {
    it("应用深色主题并清理过渡禁用标记", () => {
      stubMatchMedia(false);
      const raf = vi
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((callback) => {
          callback(0);
          return 0;
        });

      const resolved = applyThemeMode("dark");

      expect(resolved).toBe("dark");
      expect(document.documentElement.getAttribute("data-theme-mode")).toBe(
        "dark",
      );
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expect(
        document.documentElement.classList.contains("disable-transitions"),
      ).toBe(false);
      expect(raf).toHaveBeenCalled();
    });

    it("系统模式按系统偏好应用浅色主题", () => {
      stubMatchMedia(false);
      vi.spyOn(window, "requestAnimationFrame").mockImplementation(
        (callback) => {
          callback(0);
          return 0;
        },
      );

      expect(applyThemeMode("system")).toBe("light");
      expect(document.documentElement.getAttribute("data-theme-mode")).toBe(
        "system",
      );
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(document.documentElement.style.colorScheme).toBe("light");
    });
  });

  describe("subscribeToSystemTheme", () => {
    it("系统主题变化时触发回调，取消订阅后移除监听", () => {
      const { mediaQueryList, listeners } = stubMatchMedia(false);
      const onChange = vi.fn();

      const unsubscribe = subscribeToSystemTheme(onChange);

      expect(mediaQueryList.addEventListener).toHaveBeenCalledWith(
        "change",
        expect.any(Function),
      );
      const listener = itemAt([...listeners], 0);
      listener({ matches: true } as MediaQueryListEvent);
      expect(onChange).toHaveBeenCalledWith("dark");

      listener({ matches: false } as MediaQueryListEvent);
      expect(onChange).toHaveBeenLastCalledWith("light");

      unsubscribe();
      expect(mediaQueryList.removeEventListener).toHaveBeenCalledWith(
        "change",
        listener,
      );
    });

    it("缺少 matchMedia 时返回空清理函数", () => {
      vi.stubGlobal("matchMedia", undefined);
      const unsubscribe = subscribeToSystemTheme(vi.fn());

      expect(unsubscribe).toBeTypeOf("function");
      expect(() => unsubscribe()).not.toThrow();
    });
  });
});
