/**
 * @file 功能开关表单 payload 单测
 */
import { describe, expect, it } from "vitest";

import {
  buildFeatureFlagPayload,
  featureFlagFormSchema,
  parseIdList,
  type FeatureFlagFormValues,
} from "../_components/feature-flag-form-payload";

describe("parseIdList", () => {
  it("空文本返回空数组", () => {
    expect(parseIdList("")).toEqual([]);
    expect(parseIdList("   ")).toEqual([]);
  });

  it("支持逗号/中文逗号/空白分隔并去重", () => {
    expect(parseIdList("1, 2,3")).toEqual(["1", "2", "3"]);
    expect(parseIdList("1，2 1")).toEqual(["1", "2"]);
  });

  it("含非法或超出 int8 的 ID 时返回 null", () => {
    expect(parseIdList("1,abc")).toBeNull();
    expect(parseIdList("0")).toBeNull();
    expect(parseIdList("01")).toBeNull();
    expect(parseIdList("9223372036854775808")).toBeNull();
  });

  it("允许 int8 上限", () => {
    expect(parseIdList("9223372036854775807")).toEqual(["9223372036854775807"]);
  });
});

describe("featureFlagFormSchema 与 buildFeatureFlagPayload", () => {
  const validValues: FeatureFlagFormValues = {
    flagKey: "  new-dashboard  ",
    description: "  新版工作台  ",
    enabled: true,
    rolloutPercent: "25",
    targetUserIds: "1, 2, 1",
    targetRoleIds: "3",
  };

  it("合法表单值通过校验", () => {
    expect(featureFlagFormSchema.safeParse(validValues).success).toBe(true);
  });

  it("构建提交数据：去重、转数字、trim，且不包含 flagKey", () => {
    const payload = buildFeatureFlagPayload(validValues);
    expect(payload).toEqual({
      description: "新版工作台",
      enabled: true,
      rolloutPercent: 25,
      targetUserIds: ["1", "2"],
      targetRoleIds: ["3"],
    });
    expect(payload).not.toHaveProperty("flagKey");
  });

  it("灰度百分比超出 0-100 或非整数时校验失败", () => {
    expect(
      featureFlagFormSchema.safeParse({ ...validValues, rolloutPercent: "101" })
        .success,
    ).toBe(false);
    expect(
      featureFlagFormSchema.safeParse({ ...validValues, rolloutPercent: "-1" })
        .success,
    ).toBe(false);
    expect(
      featureFlagFormSchema.safeParse({
        ...validValues,
        rolloutPercent: "1.5",
      }).success,
    ).toBe(false);
  });

  it("非法开关标识校验失败", () => {
    expect(
      featureFlagFormSchema.safeParse({ ...validValues, flagKey: "Bad Key" })
        .success,
    ).toBe(false);
    expect(
      featureFlagFormSchema.safeParse({ ...validValues, flagKey: "" }).success,
    ).toBe(false);
  });

  it("白名单含非法 ID 时校验失败", () => {
    expect(
      featureFlagFormSchema.safeParse({
        ...validValues,
        targetUserIds: "abc",
      }).success,
    ).toBe(false);
    expect(
      featureFlagFormSchema.safeParse({
        ...validValues,
        targetRoleIds: "0",
      }).success,
    ).toBe(false);
  });
});
