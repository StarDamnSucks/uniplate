/**
 * @file 生产环境强制 HTTPS 单元测试
 */

import {
  forceHttpsIfNeeded,
  shouldForceHttps,
  type LocationLike,
} from "../force-https";

function createLocation(
  overrides: Partial<LocationLike> = {},
): LocationLike & { replaced: string[] } {
  const replaced: string[] = [];
  return {
    protocol: "http:",
    hostname: "admin.example.com",
    host: "admin.example.com",
    pathname: "/system/user",
    search: "?page=1",
    hash: "#top",
    replace: (url: string) => replaced.push(url),
    replaced,
    ...overrides,
  };
}

describe("force-https", () => {
  it("生产构建的明文 HTTP 页面需要跳转", () => {
    expect(
      shouldForceHttps(
        { protocol: "http:", hostname: "admin.example.com" },
        true,
      ),
    ).toBe(true);
  });

  it("HTTPS 页面不跳转", () => {
    expect(
      shouldForceHttps(
        { protocol: "https:", hostname: "admin.example.com" },
        true,
      ),
    ).toBe(false);
  });

  it("开发构建不跳转", () => {
    expect(
      shouldForceHttps(
        { protocol: "http:", hostname: "admin.example.com" },
        false,
      ),
    ).toBe(false);
  });

  it("localhost 视为安全上下文，不跳转", () => {
    for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(shouldForceHttps({ protocol: "http:", hostname }, true)).toBe(
        false,
      );
    }
  });

  it("跳转时保留 host/path/query/hash", () => {
    const location = createLocation();

    expect(forceHttpsIfNeeded(location, true)).toBe(true);
    expect(location.replaced).toEqual([
      "https://admin.example.com/system/user?page=1#top",
    ]);
  });

  it("不需要跳转时不调用 replace", () => {
    const location = createLocation({ protocol: "https:" });

    expect(forceHttpsIfNeeded(location, true)).toBe(false);
    expect(location.replaced).toEqual([]);
  });
});
