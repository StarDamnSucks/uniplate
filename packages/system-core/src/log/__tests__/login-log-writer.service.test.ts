/**
 * @file 登录日志写入器单元测试
 *
 * 覆盖唯一写入实现的字段口径、失败策略与 IP 归属地补全。
 */
import { Logger } from "@nestjs/common";

import { LoginLogWriter } from "../login-log-writer.service";

describe("LoginLogWriter", () => {
  const create = vi.fn();
  const update = vi.fn();
  const prisma = {
    sysLoginInfo: { create, update },
  };

  const writer = new LoginLogWriter(prisma as never);

  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ infoId: BigInt(10) });
    update.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.IP_GEO_API_URL;
  });

  it("把事件映射为统一的登录日志字段", async () => {
    await writer.record({
      username: "admin",
      ip: "127.0.0.1",
      status: 1,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });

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
    await writer.record({ username: "nobody" });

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
    await writer.record({ username });

    expect(create.mock.calls[0][0].data.username).toHaveLength(64);
  });

  it("写入失败只告警，不向认证流程抛出", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    create.mockRejectedValueOnce(new Error("db down"));

    await expect(writer.record({ username: "admin" })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("登录日志写入失败"),
      "db down",
    );
    warn.mockRestore();
  });

  it("公网 IP 且配置 Geo API 时异步补全归属地", async () => {
    process.env.IP_GEO_API_URL = "https://geo.example/{ip}";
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

    await writer.record({ username: "admin", ip: "8.8.8.8" });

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
    process.env.IP_GEO_API_URL = "https://geo.example/{ip}";
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await writer.record({ username: "admin", ip: "192.168.1.2" });

    expect(fetch).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
