/**
 * @file 带时区 ISO 时间校验测试
 */

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { IsZonedIsoDateTime } from "../zoned-iso-datetime";

class TimeDto {
  @IsZonedIsoDateTime()
  time!: string;
}

function errorsFor(time: unknown) {
  return validate(plainToInstance(TimeDto, { time }));
}

describe("IsZonedIsoDateTime", () => {
  it("应接受带 Z 或偏移的时间", async () => {
    for (const time of [
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00+08:00",
      "2026-01-01T00:00:00.123+0800",
      "2026-01-01T00:00+08:00",
    ]) {
      await expect(errorsFor(time)).resolves.toHaveLength(0);
    }
  });

  it("应拒绝 date-only、无时区时间、非法日期与非字符串", async () => {
    for (const time of [
      "2026-01-01",
      "2026-01-01T00:00:00",
      "2026-13-01T00:00:00Z",
      "not-a-date",
      123,
    ]) {
      await expect(errorsFor(time)).resolves.toHaveLength(1);
    }
  });
});
