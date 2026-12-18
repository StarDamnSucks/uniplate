/**
 * @file IP 白名单守卫单元测试
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { IpAllowlistGuard } from "../ip-allowlist.guard";

function createContext(ip: string, path = "/sys-users") {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ ip, path, socket: {} }),
    }),
  } as any;
}

describe("IpAllowlistGuard", () => {
  const guard = new IpAllowlistGuard();

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("未配置白名单时不限制", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "");
    expect(guard.canActivate(createContext("203.0.113.1"))).toBe(true);
  });

  it("应支持精确 IP 匹配", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "203.0.113.10, 198.51.100.5");
    expect(guard.canActivate(createContext("203.0.113.10"))).toBe(true);
    expect(() => guard.canActivate(createContext("203.0.113.11"))).toThrow(
      ForbiddenException,
    );
  });

  it("应支持 CIDR 匹配", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "10.0.0.0/8,::1");
    expect(guard.canActivate(createContext("10.1.2.3"))).toBe(true);
    expect(guard.canActivate(createContext("::1"))).toBe(true);
    expect(() => guard.canActivate(createContext("192.168.1.1"))).toThrow(
      ForbiddenException,
    );
  });

  it("健康检查始终放行", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "203.0.113.10");
    expect(guard.canActivate(createContext("10.0.0.1", "/health"))).toBe(true);
  });

  it("拆分后的 liveness/readiness 端点也应放行", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "203.0.113.10");
    expect(guard.canActivate(createContext("10.0.0.1", "/health/live"))).toBe(
      true,
    );
    expect(guard.canActivate(createContext("10.0.0.1", "/health/ready"))).toBe(
      true,
    );
  });

  it("健康检查的尾斜杠与大小写变体也应放行", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "203.0.113.10");
    expect(guard.canActivate(createContext("10.0.0.1", "/health/"))).toBe(true);
    expect(guard.canActivate(createContext("10.0.0.1", "/Health"))).toBe(true);
    expect(guard.canActivate(createContext("10.0.0.1", "/Health/Ready/"))).toBe(
      true,
    );
  });

  it("Prometheus 指标端点也受白名单约束", () => {
    vi.stubEnv("ADMIN_IP_ALLOWLIST", "203.0.113.10");
    expect(() =>
      guard.canActivate(createContext("10.0.0.1", "/metrics")),
    ).toThrow(ForbiddenException);
    expect(guard.canActivate(createContext("203.0.113.10", "/metrics"))).toBe(
      true,
    );
  });
});
