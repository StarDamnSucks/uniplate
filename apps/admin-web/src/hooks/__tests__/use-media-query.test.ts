import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { itemAt } from "@test/array";
import { useMediaQuery } from "../use-media-query";
import { useIsMobile } from "../use-mobile";

type Listener = (event: MediaQueryListEvent) => void;

function stubMatchMedia(matches: (query: string) => boolean) {
  const listeners = new Map<string, Set<Listener>>();

  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const queryListeners = listeners.get(query) ?? new Set<Listener>();
      listeners.set(query, queryListeners);

      return {
        matches: matches(query),
        addEventListener: (_type: string, listener: Listener) => {
          queryListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: Listener) => {
          queryListeners.delete(listener);
        },
      };
    }),
  );

  return listeners;
}

describe("useMediaQuery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("挂载后返回当前媒体查询结果", () => {
    stubMatchMedia(() => true);
    const { result } = renderHook(() => useMediaQuery("(min-width: 1024px)"));

    expect(result.current).toBe(true);
  });

  it("媒体查询变化时更新结果并清理监听", () => {
    const listeners = stubMatchMedia(
      (query) => query === "(min-width: 1024px)",
    );
    const { result, unmount } = renderHook(() =>
      useMediaQuery("(min-width: 1024px)"),
    );
    const queryListeners = [...(listeners.get("(min-width: 1024px)") ?? [])];

    expect(result.current).toBe(true);

    act(() => {
      for (const listener of queryListeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }
    });

    expect(result.current).toBe(false);

    unmount();
    expect(queryListeners).toHaveLength(1);
    expect(
      listeners.get("(min-width: 1024px)")?.has(itemAt(queryListeners, 0)),
    ).toBe(false);
  });
});

describe("useIsMobile", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("useIsMobile 使用 max-width: 767px 查询", () => {
    const matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMedia);

    const { result } = renderHook(() => useIsMobile());

    expect(result.current).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith("(max-width: 767px)");
  });
});
