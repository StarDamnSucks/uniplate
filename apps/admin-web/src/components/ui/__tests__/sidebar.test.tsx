import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider, useSidebar } from "../sidebar";

/** 最小消费者，暴露 provider 的 open/toggleSidebar */
function Probe() {
  const { open, toggleSidebar } = useSidebar();
  return <button onClick={toggleSidebar}>{open ? "open" : "closed"}</button>;
}

describe("SidebarProvider", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("useSidebar 在 provider 外抛错", () => {
    expect(() => render(<Probe />)).toThrow(/SidebarProvider/);
  });

  it("toggleSidebar 翻转 open", () => {
    render(
      <SidebarProvider>
        <Probe />
      </SidebarProvider>,
    );
    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("open");
    fireEvent.click(button);
    expect(button).toHaveTextContent("closed");
  });
});
