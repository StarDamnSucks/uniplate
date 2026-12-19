import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  persistence: {
    theme_mode: "client-cookie",
  } as Record<string, string>,
}));

vi.mock("@/lib/preferences/preferences-config", () => ({
  PREFERENCE_PERSISTENCE: mocks.persistence,
}));

vi.mock("@/lib/cookie.client", () => ({
  setClientCookie: vi.fn(),
}));

import { setClientCookie } from "@/lib/cookie.client";

import { persistPreference } from "../preferences-storage";

describe("persistPreference", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.persistence["theme_mode"] = "client-cookie";
  });

  it("client-cookie 模式写入 cookie", () => {
    persistPreference("theme_mode", "dark");

    expect(setClientCookie).toHaveBeenCalledWith("theme_mode", "dark");
  });

  it("none 模式不持久化", () => {
    mocks.persistence["theme_mode"] = "none";
    persistPreference("theme_mode", "dark");

    expect(setClientCookie).not.toHaveBeenCalled();
  });

  it("未知模式不执行任何持久化", () => {
    mocks.persistence["theme_mode"] = "unknown";
    persistPreference("theme_mode", "dark");

    expect(setClientCookie).not.toHaveBeenCalled();
  });
});
