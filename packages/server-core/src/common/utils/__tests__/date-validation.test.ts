/**
 * @file 日期参数校验测试
 */

import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { validateDateParam } from "../date-validation";

describe("validateDateParam", () => {
  it("应接受带时区的完整 ISO 时间", () => {
    expect(validateDateParam("2020-01-01T00:00:00Z").toISOString()).toBe(
      "2020-01-01T00:00:00.000Z",
    );
  });

  it("应拒绝 date-only 与无时区时间", () => {
    for (const value of ["2020-01-01", "2020-01-01T00:00:00"]) {
      expect(() => validateDateParam(value)).toThrow(BadRequestException);
    }
  });

  it("下限应显式按 UTC 零点比较，不受服务器时区影响", () => {
    expect(() => validateDateParam("2019-12-31T23:59:59Z")).toThrow(
      "2020-01-01T00:00:00.000Z",
    );
  });
});
