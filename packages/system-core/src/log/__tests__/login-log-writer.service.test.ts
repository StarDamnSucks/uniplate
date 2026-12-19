/**
 * @file 登录日志写入器单元测试
 *
 * 覆盖唯一写入实现的字段口径、失败策略与 IP 归属地补全。
 */
import { Logger } from "@nestjs/common";

import {
  LOGIN_LOG_STATS,
  LoginLogWriter,
} from "../login-log-writer.service";

describe("LoginLogWriter", () => {
  const create = vi.fn();
  const update = vi.fn();
  const prisma = {
    sysLoginInfo: { create, update },
  };

  const writer = new LoginLogWriter(prisma as never);

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(LOGIN_LOG_STATS, {
      written: 0,
      retries: 0,
      deadLettered: 0,
      lost: 0,
      pending: 0,
    });
    create.mockResolvedValue({ infoId: BigInt(10) });
    update.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env["IP_GEO_API_URL"];
  });

  it("把事件映射为统一的登录日志字段", async () => {
    writer.record({
      username: "admin",
      ip: "127.0.0.1",
      status: 1,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    await writer.onApplicationShutdown();

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        username: "admin",
        ipAddress: "127.0.0.1",
        loginLocation: "本机",
        browser: expect.stringContaining("Chrome"),
        operationSystem: expect.stringContaining("macOS"),
        status: 1,
        msg: "",
        loginTime: expect.any(Date),
      }),
    });
  });

  it("缺省 status/msg/ip 时使用与表默认值一致的字段", async () => {
    writer.record({ username: "nobody" });
    await writer.onApplicationShutdown();

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        username: "nobody",
        ipAddress: "",
        loginLocation: "",
        status: 0,
        msg: "",
      }),
    });
  });

  it("超长用户名完整保留，不在此处截断", async () => {
    const username = "u".repeat(64);
    writer.record({ username });
    await writer.onApplicationShutdown();

    expect(create.mock.calls[0]?.[0].data.username).toHaveLength(64);
  });

  it("record 同步返回，不等待数据库写入完成", async () => {
    let release!: (value: { infoId: bigint }) => void;
    create.mockReturnValueOnce(
      new Promise<{ infoId: bigint }>((resolve) => {
        release = resolve;
      }),
    );

    const result = writer.record({ username: "admin" });

    expect(result).toBeUndefined();
    expect(LOGIN_LOG_STATS.pending).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);

    release({ infoId: BigInt(10) });
    await writer.onApplicationShutdown();
    expect(LOGIN_LOG_STATS).toMatchObject({ written: 1, pending: 0 });
  });

  it("应用关闭时等待未完成的登录日志写完", async () => {
    let release!: (value: { infoId: bigint }) => void;
    create.mockReturnValueOnce(
      new Promise<{ infoId: bigint }>((resolve) => {
        release = resolve;
      }),
    );
    writer.record({ username: "admin" });

    let drained = false;
    const shutdown = writer.onApplicationShutdown().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    release({ infoId: BigInt(10) });
    await shutdown;
    expect(drained).toBe(true);
    expect(LOGIN_LOG_STATS).toMatchObject({ written: 1, pending: 0 });
  });

  it("写入失败后自动重试，恢复时记录不丢失", async () => {
    vi.useFakeTimers();
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    create
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce({ infoId: BigInt(10) });

    try {
      writer.record({ username: "admin" });
      await vi.advanceTimersByTimeAsync(300);
      await writer.onApplicationShutdown();

      expect(create).toHaveBeenCalledTimes(2);
      expect(LOGIN_LOG_STATS).toMatchObject({
        written: 1,
        retries: 1,
        lost: 0,
        pending: 0,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("重试耗尽后计入丢失并告警，不向认证流程抛出", async () => {
    vi.useFakeTimers();
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    create.mockRejectedValue(new Error("db down"));

    try {
      expect(writer.record({ username: "admin" })).toBeUndefined();
      await vi.advanceTimersByTimeAsync(700);
      await writer.onApplicationShutdown();

      expect(create).toHaveBeenCalledTimes(3);
      expect(LOGIN_LOG_STATS).toMatchObject({
        written: 0,
        retries: 2,
        deadLettered: 0,
        lost: 1,
        pending: 0,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("登录日志写入失败"),
        "db down",
      );
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("登录日志写入失败，重试耗尽"),
      );
      expect(error).toHaveBeenCalledWith(expect.stringContaining("db down"));
    } finally {
      warn.mockRestore();
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it("公网 IP 且配置 Geo API 时异步补全归属地", async () => {
    process.env["IP_GEO_API_URL"] = "https://geo.example/{ip}";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        text: () =>
          Promise.resolve(
            JSON.stringify({
              country: "中国",
              regionName: "广东",
              city: "深圳",
            }),
          ),
      }),
    );

    writer.record({ username: "admin", ip: "8.8.8.8" });
    await writer.onApplicationShutdown();

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ loginLocation: "" }),
    });
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        where: { infoId: BigInt(10) },
        data: { loginLocation: "中国 广东 深圳" },
      }),
    );
  });

  it("内网 IP 不外发查询也不回写", async () => {
    process.env["IP_GEO_API_URL"] = "https://geo.example/{ip}";
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    writer.record({ username: "admin", ip: "192.168.1.2" });
    await writer.onApplicationShutdown();

    expect(fetch).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
