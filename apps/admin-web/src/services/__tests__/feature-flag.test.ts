/**
 * @file 功能开关响应转换测试
 */
import { describe, expect, it } from "vitest";

import { transformFeatureFlag } from "../transform/feature-flag";
import { FEATURE_FLAG_CONTRACT_MAP } from "@/types/models";
import type { FeatureFlagResponse } from "@/types/api";

const fixture = {
  flagId: "9007199254740993",
  flagKey: "new-dashboard",
  description: "新版工作台",
  enabled: true,
  rolloutPercent: 30,
  targetUserIds: ["1", "2"],
  targetRoleIds: ["3"],
  createTime: "2026-01-01T00:00:00.000Z",
  updateTime: "2026-02-01T00:00:00.000Z",
} satisfies FeatureFlagResponse;

describe("transformFeatureFlag", () => {
  it("flagId 映射为 id，其余字段逐个映射", () => {
    const result = transformFeatureFlag(fixture);
    expect(result).toEqual({
      id: "9007199254740993",
      flagKey: "new-dashboard",
      description: "新版工作台",
      enabled: true,
      rolloutPercent: 30,
      targetUserIds: ["1", "2"],
      targetRoleIds: ["3"],
      createTime: "2026-01-01T00:00:00.000Z",
      updateTime: "2026-02-01T00:00:00.000Z",
    });
  });

  it("契约映射登记的每个响应字段都出现在转换结果中", () => {
    const result = transformFeatureFlag(fixture);
    for (const key of Object.keys(fixture)) {
      const mapped =
        FEATURE_FLAG_CONTRACT_MAP[
          key as keyof typeof FEATURE_FLAG_CONTRACT_MAP
        ];
      expect(result).toHaveProperty(mapped);
    }
  });

  it("缺失白名单数组时安全降级为空数组", () => {
    const result = transformFeatureFlag({
      ...fixture,
      targetUserIds: undefined as unknown as string[],
      targetRoleIds: undefined as unknown as string[],
    });
    expect(result.targetUserIds).toEqual([]);
    expect(result.targetRoleIds).toEqual([]);
  });
});
