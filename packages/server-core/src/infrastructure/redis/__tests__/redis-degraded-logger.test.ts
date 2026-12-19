/**
 * @file Redis 降级日志节流器单元测试
 *
 * 覆盖连接类错误的合并策略与恢复日志，以及非连接类错误不节流的行为。
 */

import { Logger } from "@nestjs/common";
import {
  isRedisConnectionError,
  RedisDegradedLogger,
  REDIS_DEGRADED_LOG_INTERVAL_MS,
} from "../redis-degraded-logger";

/** 构造一个典型的连接类错误（Redis 进程未启动） */
function connectionError(): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(
    "connect ECONNREFUSED 127.0.0.1:6379",
  );
  error.code = "ECONNREFUSED";
  return error;
}

describe("isRedisConnectionError", () => {
  it("应识别连接类错误", () => {
    expect(isRedisConnectionError(connectionError())).toBe(true);

    const maxRetries = new Error(
      'Reached the max retries per request limit (which is 1). Refer to "maxRetriesPerRequest" option for details.',
    );
    maxRetries.name = "MaxRetriesPerRequestError";
    expect(isRedisConnectionError(maxRetries)).toBe(true);

    expect(isRedisConnectionError(new Error("Connection is closed."))).toBe(
      true,
    );
  });

  it("不应把 Lua/数据格式错误当作连接故障", () => {
    expect(
      isRedisConnectionError(new Error("ERR Error compiling script")),
    ).toBe(false);

    const wrongType = new Error(
      "WRONGTYPE Operation against a key holding the wrong kind of value",
    );
    wrongType.name = "ReplyError";
    expect(isRedisConnectionError(wrongType)).toBe(false);

    expect(isRedisConnectionError(new SyntaxError("Unexpected token"))).toBe(
      false,
    );
  });
});

describe("RedisDegradedLogger", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let log: ReturnType<typeof vi.spyOn>;
  let degraded: RedisDegradedLogger;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    degraded = new RedisDegradedLogger(new Logger("test"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("首次连接失败立即记录一条", () => {
    degraded.failure("读取失败", connectionError());

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("同一窗口内的重复失败合并为一条", () => {
    for (let i = 0; i < 100; i++) {
      degraded.failure("读取失败", connectionError());
    }

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("超过间隔后记录一条带累计次数的汇总", () => {
    degraded.failure("读取失败", connectionError());
    for (let i = 0; i < 5; i++) {
      degraded.failure("读取失败", connectionError());
    }

    vi.advanceTimersByTime(REDIS_DEGRADED_LOG_INTERVAL_MS);
    degraded.failure("读取失败", connectionError());

    expect(warn).toHaveBeenCalledTimes(2);
    // 汇总条数包含触发汇总的这一次失败
    expect(String(warn.mock.calls[1][0])).toContain("6 次");
  });

  it("恢复后只记录一条恢复日志", () => {
    degraded.failure("读取失败", connectionError());

    degraded.success();
    degraded.success();

    expect(log).toHaveBeenCalledTimes(1);
  });

  it("未发生故障时成功操作不记录日志", () => {
    degraded.success();

    expect(log).not.toHaveBeenCalled();
  });

  it("非连接类错误每次都记录", () => {
    const luaError = new Error("ERR Error compiling script");

    degraded.failure("Lua 执行失败", luaError);
    degraded.failure("Lua 执行失败", luaError);

    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("非连接类错误不影响连接故障的节流状态", () => {
    degraded.failure("读取失败", connectionError());
    degraded.failure("Lua 执行失败", new Error("ERR Error compiling script"));
    degraded.failure("读取失败", connectionError());

    expect(warn).toHaveBeenCalledTimes(2);
  });
});
