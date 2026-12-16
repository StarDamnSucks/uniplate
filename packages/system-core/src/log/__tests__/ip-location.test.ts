/**
 * @file 登录 IP 归属地解析测试
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { getStaticIpLocation, lookupIpLocation } from "../ip-location";

describe("ip-location", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("本机与内网地址应直接标注", () => {
    expect(getStaticIpLocation("127.0.0.1")).toBe("本机");
    expect(getStaticIpLocation("::1")).toBe("本机");
    expect(getStaticIpLocation("::ffff:127.0.0.1")).toBe("本机");
    expect(getStaticIpLocation("10.1.2.3")).toBe("内网");
    expect(getStaticIpLocation("192.168.1.10")).toBe("内网");
    expect(getStaticIpLocation("172.20.0.5")).toBe("内网");
    expect(getStaticIpLocation("8.8.8.8")).toBeNull();
  });

  it("公网 IP 未配置 Geo API 时返回空串且不发起请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupIpLocation("8.8.8.8")).resolves.toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("IPv4 保留/私有网段不应外发查询", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const reserved = [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.1.2.3",
      "169.254.1.1",
      "172.20.0.5",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.10",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
    ];
    for (const ip of reserved) {
      await expect(lookupIpLocation(ip), ip).resolves.toBe("内网");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("IPv6 保留/私有网段不应外发查询", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const reserved = [
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "2001:db8::1",
    ];
    for (const ip of reserved) {
      await expect(lookupIpLocation(ip), ip).resolves.toBe("内网");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("非法 IP 不应外发查询", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupIpLocation("not-an-ip")).resolves.toBe("");
    await expect(lookupIpLocation("999.1.1.1")).resolves.toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("公网 IPv6 仍可查询", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "0" },
      text: async () => JSON.stringify({ country: "中国" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupIpLocation("2400:3200::1")).resolves.toBe("中国");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("配置 Geo API 后应拼接归属地", async () => {
    vi.stubEnv(
      "IP_GEO_API_URL",
      "http://geo.test/{ip}?fields=country,regionName,city",
    );
    const payload = {
      country: "中国",
      regionName: "广东",
      city: "深圳",
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "0" },
      text: async () => JSON.stringify(payload),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupIpLocation("8.8.8.8")).resolves.toBe("中国 广东 深圳");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://geo.test/8.8.8.8?fields=country,regionName,city",
      expect.objectContaining({
        headers: { Accept: "application/json" },
        redirect: "manual",
      }),
    );
  });

  it("Geo API 失败时返回空串", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timeout")));

    await expect(lookupIpLocation("8.8.8.8")).resolves.toBe("");
  });
});
