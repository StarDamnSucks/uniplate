import {
  setClientCookie,
  getClientCookie,
  deleteClientCookie,
} from "../cookie.client";

describe("cookie.client", () => {
  beforeEach(() => {
    document.cookie.split(";").forEach((c) => {
      const key = c.split("=")[0].trim();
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
});
