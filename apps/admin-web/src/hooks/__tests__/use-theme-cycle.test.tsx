import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";

import { useThemeCycle } from "../use-theme-cycle";

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <PreferencesStoreProvider themeMode="light">
      {children}
    </PreferencesStoreProvider>
  );
}

describe("useThemeCycle", () => {
  it("应按 light → dark → system 循环主题", async () => {
    const { result } = renderHook(() => useThemeCycle(), { wrapper: Wrapper });

    expect(result.current.themeMode).toBe("light");

    act(() => result.current.cycleTheme());
    await waitFor(() => expect(result.current.themeMode).toBe("dark"));

    act(() => result.current.cycleTheme());
    await waitFor(() => expect(result.current.themeMode).toBe("system"));

    act(() => result.current.cycleTheme());
    await waitFor(() => expect(result.current.themeMode).toBe("light"));
  });
});
