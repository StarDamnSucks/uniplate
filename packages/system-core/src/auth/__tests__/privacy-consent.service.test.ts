/**
 * @file 隐私政策同意记录服务单元测试
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Logger } from "@nestjs/common";
import { PRIVACY_POLICY_VERSION } from "@uniplate/contracts";
import { PrivacyConsentService } from "../privacy-consent.service";

describe("PrivacyConsentService", () => {
  const mockPrisma = {
    sysPrivacyConsent: {
      createMany: vi.fn(),
    },
  };

  let service: PrivacyConsentService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    mockPrisma.sysPrivacyConsent.createMany.mockResolvedValue({ count: 1 });
    service = new PrivacyConsentService(mockPrisma as any);
  });

  it("应写入当前政策版本、IP 与 User-Agent，并跳过重复记录", async () => {
    await service.recordLoginConsent(
      BigInt(7),
      "203.0.113.8",
      "Mozilla/5.0 Test",
    );

    expect(mockPrisma.sysPrivacyConsent.createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: BigInt(7),
          policyVersion: PRIVACY_POLICY_VERSION,
          ipAddress: "203.0.113.8",
          userAgent: "Mozilla/5.0 Test",
        },
      ],
      skipDuplicates: true,
    });
  });

  it("缺少 IP / UA 时应写 null 且截断超长字段", async () => {
    await service.recordLoginConsent(
      BigInt(8),
      undefined,
      "x".repeat(600),
    );

    const call = mockPrisma.sysPrivacyConsent.createMany.mock.calls[0]?.[0];
    expect(call.data[0].ipAddress).toBeNull();
    expect(call.data[0].userAgent).toHaveLength(512);
  });

  it("写库失败时应吞掉异常，不影响登录流程", async () => {
    mockPrisma.sysPrivacyConsent.createMany.mockRejectedValue(
      new Error("db down"),
    );

    await expect(
      service.recordLoginConsent(BigInt(9), "127.0.0.1", "ua"),
    ).resolves.toBeUndefined();
    expect(Logger.prototype.warn).toHaveBeenCalled();
  });
});
