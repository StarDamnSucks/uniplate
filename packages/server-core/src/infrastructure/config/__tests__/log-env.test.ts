import { describe, expect, it } from "vitest";
import { getLogEnv } from "../log-env";

describe("logEnvSchema", () => {
  it("空字符串视为未设置", () => {
    const env = getLogEnv({
      LOG_RETENTION_DAYS: "",
      LOG_ARCHIVE_RETENTION_DAYS: "",
      LOG_RETENTION_TIMEZONE: "",
      OPERATION_LOG_SPOOL_DIR: "",
    });

    expect(env.LOG_RETENTION_DAYS).toBeUndefined();
    expect(env.LOG_ARCHIVE_RETENTION_DAYS).toBeUndefined();
    expect(env.LOG_RETENTION_TIMEZONE).toBeUndefined();
    expect(env.OPERATION_LOG_SPOOL_DIR).toBeUndefined();
  });

  it("解析合法配置", () => {
    const env = getLogEnv({
      LOG_RETENTION_DAYS: "90",
      LOG_ARCHIVE_RETENTION_DAYS: "30",
      LOG_ARCHIVE_BATCH_SIZE: "2000",
      LOG_ARCHIVE_MAX_BATCHES: "50",
      LOG_RETENTION_TIMEZONE: "UTC",
      LOG_ARCHIVE_REQUIRE_LOCK: "true",
      OPERATION_LOG_SPOOL_DIR: "  /var/lib/uniplate/operation-log-spool  ",
    });

    expect(env).toMatchObject({
      LOG_RETENTION_DAYS: 90,
      LOG_ARCHIVE_RETENTION_DAYS: 30,
      LOG_ARCHIVE_BATCH_SIZE: 2000,
      LOG_ARCHIVE_MAX_BATCHES: 50,
      LOG_RETENTION_TIMEZONE: "UTC",
      LOG_ARCHIVE_REQUIRE_LOCK: "true",
      OPERATION_LOG_SPOOL_DIR: "/var/lib/uniplate/operation-log-spool",
    });
  });

  it("拒绝越界的保留天数与批大小", () => {
    expect(() => getLogEnv({ LOG_RETENTION_DAYS: "-1" })).toThrow(
      /LOG_RETENTION_DAYS/,
    );
    expect(() => getLogEnv({ LOG_ARCHIVE_BATCH_SIZE: "0" })).toThrow(
      /LOG_ARCHIVE_BATCH_SIZE/,
    );
    expect(() => getLogEnv({ LOG_ARCHIVE_MAX_BATCHES: "1001" })).toThrow(
      /LOG_ARCHIVE_MAX_BATCHES/,
    );
  });

  it("拒绝非法时区与布尔值", () => {
    expect(() => getLogEnv({ LOG_RETENTION_TIMEZONE: "Mars/Olympus" })).toThrow(
      /LOG_RETENTION_TIMEZONE/,
    );
    expect(() => getLogEnv({ LOG_ARCHIVE_REQUIRE_LOCK: "yes" })).toThrow(
      /LOG_ARCHIVE_REQUIRE_LOCK/,
    );
  });

});
