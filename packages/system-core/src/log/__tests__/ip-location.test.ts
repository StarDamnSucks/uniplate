/**
 * @file 登录 IP 归属地解析测试
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { CircuitBreaker } from "@uniplate/server-core";
import {
  createGeoCircuitBreaker,
  GEO_LOOKUP_STATS,
  getStaticIpLocation,
  lookupIpLocation,
  registerGeoLookupObserver,
} from "../ip-location";

const INITIAL_STATS = { ...GEO_LOOKUP_STATS };

describe("ip-location", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    Object.assign(GEO_LOOKUP_STATS, INITIAL_STATS);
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

    await expect(
      lookupIpLocation("2400:3200::1", {
        breaker: new CircuitBreaker(),
      }),
    ).resolves.toBe("中国");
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

    await expect(
      lookupIpLocation("8.8.8.8", { breaker: new CircuitBreaker() }),
    ).resolves.toBe("中国 广东 深圳");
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

    await expect(
      lookupIpLocation("8.8.8.8", { breaker: new CircuitBreaker() }),
    ).resolves.toBe("");
  });

  it("连续失败后熔断短路不再请求，冷却结束后只放行一个探测", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi.fn().mockRejectedValue(new Error("timeout"));
    vi.stubGlobal("fetch", fetchMock);
    let now = 1_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 5_000,
      now: () => now,
    });

    await lookupIpLocation("8.8.8.8", { breaker });
    await lookupIpLocation("8.8.8.8", { breaker });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(breaker.currentState).toBe("open");

    // 熔断打开：直接短路，不发起请求
    await expect(lookupIpLocation("8.8.8.8", { breaker })).resolves.toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(GEO_LOOKUP_STATS.skipped).toBe(1);

    // 冷却结束：半开只放行一个探测
    now += 5_000;
    await lookupIpLocation("8.8.8.8", { breaker });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("成功查询会通知观测器并更新共享统计", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => "0" },
        text: async () => JSON.stringify({ country: "中国" }),
      }),
    );
    const events: Array<[string, number]> = [];
    const unregister = registerGeoLookupObserver((outcome, duration) => {
      events.push([outcome, duration]);
    });

    try {
      await lookupIpLocation("8.8.8.8", { breaker: new CircuitBreaker() });
    } finally {
      unregister();
    }

    expect(GEO_LOOKUP_STATS.attempts).toBe(1);
    expect(GEO_LOOKUP_STATS.failures).toBe(0);
    expect(GEO_LOOKUP_STATS.circuitState).toBe("closed");
    expect(events).toHaveLength(1);
    expect(events[0]![0]).toBe("success");
    expect(events[0]![1]).toBeGreaterThanOrEqual(0);
  });

  it("HTTP 非 2xx、超长响应与非法 JSON 都按失败处理", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        headers: { get: () => "0" },
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => String(9 * 1024) },
        text: async () => "{}",
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => "0" },
        text: async () => "not-json",
      });
    vi.stubGlobal("fetch", fetchMock);
    const breaker = new CircuitBreaker({ failureThreshold: 10 });

    for (let index = 0; index < 3; index++) {
      await expect(
        lookupIpLocation("8.8.8.8", { breaker }),
      ).resolves.toBe("");
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(GEO_LOOKUP_STATS.failures).toBe(3);
    expect(breaker.failureCount).toBe(3);
  });

  it("熔断参数从环境变量读取，非法值回退默认", () => {
    const configured = createGeoCircuitBreaker({
      IP_GEO_CIRCUIT_FAILURES: "2",
      IP_GEO_CIRCUIT_COOLDOWN_MS: "0",
    } as NodeJS.ProcessEnv);
    configured.recordFailure();
    configured.recordFailure();
    // cooldown=0：打开后读取状态立即进入半开，允许一次探测
    expect(configured.currentState).toBe("half-open");
    expect(configured.tryAcquire()).toBe(true);

    const fallback = createGeoCircuitBreaker({
      IP_GEO_CIRCUIT_FAILURES: "abc",
      IP_GEO_CIRCUIT_COOLDOWN_MS: "-1",
    } as NodeJS.ProcessEnv);
    for (let index = 0; index < 4; index++) fallback.recordFailure();
    expect(fallback.currentState).toBe("closed");
    fallback.recordFailure();
    expect(fallback.currentState).toBe("open");
  });

  it("观测器抛错不影响查询结果", async () => {
    vi.stubEnv("IP_GEO_API_URL", "http://geo.test/{ip}");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => "0" },
        text: async () => JSON.stringify({ country: "中国" }),
      }),
    );
    const unregister = registerGeoLookupObserver(() => {
      throw new Error("metrics down");
    });

    try {
      await expect(
        lookupIpLocation("8.8.8.8", { breaker: new CircuitBreaker() }),
      ).resolves.toBe("中国");
    } finally {
      unregister();
    }
  });
});
