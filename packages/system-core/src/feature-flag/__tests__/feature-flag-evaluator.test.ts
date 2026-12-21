/**
 * @file 功能开关评估器单元测试
 *
 * 覆盖验收要求：默认值（未配置/关闭走旧路径）、按比例分桶稳定、
 * 用户/角色白名单命中与百分比边界。
 */

import { describe, expect, it } from "vitest";
import {
  evaluateFeatureFlag,
  featureFlagBucket,
  type FeatureFlagSnapshot,
} from "../feature-flag-evaluator";

/** 全量开启的基线开关 */
const enabledAll: FeatureFlagSnapshot = {
  flagKey: "new-dashboard",
  enabled: true,
  rolloutPercent: 100,
  targetUserIds: [],
  targetRoleIds: [],
};

describe("featureFlagBucket", () => {
  it("同一 flagKey + userId 始终落在同一个 0-99 桶", () => {
    const bucket = featureFlagBucket("new-dashboard", "42");
    expect(bucket).toBeGreaterThanOrEqual(0);
    expect(bucket).toBeLessThan(100);
    expect(featureFlagBucket("new-dashboard", "42")).toBe(bucket);
    expect(featureFlagBucket("new-dashboard", "42")).toBe(bucket);
  });

  it("固定测试向量：哈希实现变更会让既有灰度人群漂移", () => {
    expect(featureFlagBucket("new-dashboard", "1")).toBe(29);
    expect(featureFlagBucket("new-dashboard", "2")).toBe(72);
    expect(featureFlagBucket("new-dashboard", "1001")).toBe(72);
    // 不同开关对同一用户得到不同桶，避免同一批人总是先被灰度
    expect(featureFlagBucket("dark-mode", "1")).toBe(10);
  });
});

describe("evaluateFeatureFlag", () => {
  it("未配置的开关默认关闭（走旧路径）", () => {
    const context = { userId: "1", roleIds: ["1"] };
    expect(evaluateFeatureFlag(null, context)).toBe(false);
    expect(evaluateFeatureFlag(undefined, context)).toBe(false);
  });

  it("总开关关闭时忽略白名单与百分比，一律走旧路径", () => {
    const context = { userId: "1", roleIds: ["1"] };
    expect(
      evaluateFeatureFlag(
        {
          ...enabledAll,
          enabled: false,
          targetUserIds: ["1"],
          targetRoleIds: ["1"],
        },
        context,
      ),
    ).toBe(false);
  });

  it("用户白名单命中即开启（百分比为 0 也生效）", () => {
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0, targetUserIds: ["1"] },
        { userId: "1", roleIds: [] },
      ),
    ).toBe(true);
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0, targetUserIds: ["1"] },
        { userId: "2", roleIds: [] },
      ),
    ).toBe(false);
  });

  it("角色白名单命中即开启", () => {
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0, targetRoleIds: ["3"] },
        { userId: "9", roleIds: ["2", "3"] },
      ),
    ).toBe(true);
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0, targetRoleIds: ["3"] },
        { userId: "9", roleIds: ["2"] },
      ),
    ).toBe(false);
  });

  it("百分比 100 对任意已登录用户开启，0 关闭", () => {
    expect(
      evaluateFeatureFlag(enabledAll, { userId: "123", roleIds: [] }),
    ).toBe(true);
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0 },
        { userId: "123", roleIds: [] },
      ),
    ).toBe(false);
  });

  it("中间百分比按稳定分桶判定（bucket < rolloutPercent）", () => {
    // new-dashboard / user 1 的桶为 29
    const context = { userId: "1", roleIds: [] };
    expect(
      evaluateFeatureFlag({ ...enabledAll, rolloutPercent: 30 }, context),
    ).toBe(true);
    expect(
      evaluateFeatureFlag({ ...enabledAll, rolloutPercent: 29 }, context),
    ).toBe(false);
  });

  it("匿名用户不参与百分比分桶（无稳定标识），但可命中角色白名单", () => {
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 100 },
        { userId: null, roleIds: [] },
      ),
    ).toBe(false);
    expect(
      evaluateFeatureFlag(
        { ...enabledAll, rolloutPercent: 0, targetRoleIds: ["2"] },
        { userId: null, roleIds: ["2"] },
      ),
    ).toBe(true);
  });
});
