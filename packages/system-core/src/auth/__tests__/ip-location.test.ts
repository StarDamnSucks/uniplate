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

  it("公网 IP 未配置 Geo API 时返回空串", async () => {
    await expect(lookupIpLocation("8.8.8.8")).resolves.toBe("");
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
