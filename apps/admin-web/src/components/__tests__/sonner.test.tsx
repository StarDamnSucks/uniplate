import { act, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";

import { Toaster } from "@/components/ui/sonner";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";

describe("Toaster", () => {
  it("Toast 应提供手动关闭按钮", async () => {
    render(
      <PreferencesStoreProvider themeMode="light">
        <Toaster />
      </PreferencesStoreProvider>,
    );

    act(() => {
      toast.error("服务器错误");
    });

    expect(await screen.findByText("服务器错误")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "关闭提示" }),
    ).toBeInTheDocument();
  });
});
