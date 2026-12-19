import {
  setClientCookie,
  getClientCookie,
  deleteClientCookie,
  getAuthCookie,
  deleteAuthCookie,
} from "../cookie.client";

describe("cookie.client", () => {
  beforeEach(() => {
    document.cookie.split(";").forEach((c) => {
      const key = c.split("=")[0]?.trim();
      if (key) document.cookie = `${key}=; max-age=0; path=/`;
    });
  });

  it("设置和读取 cookie", () => {
    setClientCookie("test_key", "test_value");
    expect(getClientCookie("test_key")).toBe("test_value");
  });

  it("读取不存在的 cookie 返回 null", () => {
    expect(getClientCookie("nonexistent")).toBeNull();
  });

  it("删除 cookie", () => {
    setClientCookie("to_delete", "value");
    deleteClientCookie("to_delete");
    expect(getClientCookie("to_delete")).toBeNull();
  });

  it("编码特殊字符", () => {
    setClientCookie("special", "a=b&c=d");
    expect(getClientCookie("special")).toBe("a=b&c=d");
  });

  it("getAuthCookie 优先读取 __Host- 前缀", () => {
    const getter = vi
      .spyOn(document, "cookie", "get")
      .mockReturnValue("csrf_token=legacy; __Host-csrf_token=host");

    expect(getAuthCookie("csrf_token")).toBe("host");
    getter.mockRestore();
  });

  it("getAuthCookie 兼容无前缀 Cookie", () => {
    document.cookie = "csrf_token=legacy; path=/";

    expect(getAuthCookie("csrf_token")).toBe("legacy");
  });

  it("deleteAuthCookie 同时删除两种名字", () => {
    const setter = vi.spyOn(document, "cookie", "set");

    deleteAuthCookie("csrf_token");

    expect(setter.mock.calls.map(([value]) => value)).toEqual([
      "__Host-csrf_token=; max-age=0; path=/; SameSite=Lax",
      "csrf_token=; max-age=0; path=/; SameSite=Lax",
    ]);
    setter.mockRestore();
  });
});
