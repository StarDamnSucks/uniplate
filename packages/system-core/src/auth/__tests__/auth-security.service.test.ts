import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_LOCKOUT_TTL,
  BCRYPT_SALT_ROUNDS,
  LOGIN_LOCKOUT_TTL,
  MAX_ACCOUNT_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
} from "../auth.constants";
import { AuthSecurityService } from "../auth-security.service";

/** 构造带内存存储的 Redis mock */
function createRedisMock() {
  const store = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    getClient: vi.fn(() => ({
      del: vi.fn(async (...keys: string[]) => {
        for (const key of keys) store.delete(key);
      }),
      scanStream: ({ match }: { match: string }) => {
        const prefix = match.replace(/\*$/, "");
        return (async function* () {
          yield [...store.keys()].filter((key) => key.startsWith(prefix));
        })();
      },
    })),
  };

  return { redis, store };
}

describe("AuthSecurityService 登录失败计数 key", () => {
  it("应按用户名 + IP 隔离失败计数", () => {
    const service = new AuthSecurityService(createRedisMock().redis as any);

    expect(service.getFailKey("admin", "1.2.3.4")).toBe(
      "auth:fail:admin:1.2.3.4",
    );
    expect(service.getFailKey("admin", "5.6.7.8")).not.toBe(
      service.getFailKey("admin", "1.2.3.4"),
    );
    expect(service.getFailKey("admin")).toBe("auth:fail:admin:unknown");
  });

  it("大小写与前后空白不同的用户名应使用同一失败计数 key", () => {
    const service = new AuthSecurityService(createRedisMock().redis as any);
    const ip = "1.2.3.4";

    expect(service.getFailKey(" Admin ", ip)).toBe(
      service.getFailKey("admin", ip),
    );
  });
});

describe("AuthSecurityService CSRF Token 生成", () => {
  it("应生成每次不同的 64 位十六进制随机 Token", () => {
    const { redis } = createRedisMock();
    const service = new AuthSecurityService(redis as any);

    const tokens = new Set(
      Array.from({ length: 16 }, () => service.generateCsrfToken()),
    );

    expect(tokens.size).toBe(16);
    for (const token of tokens) {
      expect(token).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("生成 Token 不应读写 Redis", () => {
    const { redis } = createRedisMock();
    const service = new AuthSecurityService(redis as any);

    service.generateCsrfToken();

    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
    expect(redis.getClient).not.toHaveBeenCalled();
  });
});

describe("AuthSecurityService Timing Attack dummy hash", () => {
  it("dummy hash 的 bcrypt 成本应与新密码哈希一致", () => {
    const service = new AuthSecurityService(createRedisMock().redis as any);
    const cost = Number(service.getDummyHash().split("$")[2]);

    expect(cost).toBe(BCRYPT_SALT_ROUNDS);
    expect(cost).toBeGreaterThanOrEqual(12);
  });
});

describe("AuthSecurityService 内存降级", () => {
  function createFailingService() {
    const redis = {
      get: vi.fn().mockRejectedValue(new Error("redis down")),
      getClient: vi.fn(() => ({
        eval: vi.fn().mockRejectedValue(new Error("redis down")),
      })),
    };
    return { service: new AuthSecurityService(redis as any) };
  }

  it("应按用户名 + IP 隔离计数，超限后拒绝下一次尝试", async () => {
    const { service } = createFailingService();
    const failKey = service.getFailKey("admin", "1.1.1.1");
    const reserve = () =>
      service.reserveLoginAttempt(failKey, LOGIN_LOCKOUT_TTL, MAX_LOGIN_ATTEMPTS);

    for (let i = 0; i < MAX_LOGIN_ATTEMPTS; i++) {
      await reserve();
    }

    await expect(reserve()).rejects.toThrow("登录失败次数过多");
    // 换一个 IP 不受影响
    await expect(
      service.reserveLoginAttempt(
        service.getFailKey("admin", "2.2.2.2"),
        LOGIN_LOCKOUT_TTL,
        MAX_LOGIN_ATTEMPTS,
      ),
    ).resolves.toBeUndefined();
  });

  it("轮换 IP 时账号维度计数仍应触发锁定", async () => {
    const { service } = createFailingService();
    const accountKey = service.getAccountFailKey("admin");
    const reserve = () =>
      service.reserveLoginAttempt(
        accountKey,
        ACCOUNT_LOCKOUT_TTL,
        MAX_ACCOUNT_LOGIN_ATTEMPTS,
      );

    for (let i = 0; i < MAX_ACCOUNT_LOGIN_ATTEMPTS; i++) {
      await reserve();
    }

    await expect(reserve()).rejects.toThrow("登录失败次数过多");
  });

  it("登录成功时应清除内存失败计数", async () => {
    const { service } = createFailingService();
    const failKey = service.getFailKey("admin", "1.1.1.1");

    await service.reserveLoginAttempt(
      failKey,
      LOGIN_LOCKOUT_TTL,
      MAX_LOGIN_ATTEMPTS,
    );
    await service.clearLoginFailures(failKey);

    // 清除后重新从 1 开始计数，不会立刻锁定
    await expect(
      service.reserveLoginAttempt(
        failKey,
        LOGIN_LOCKOUT_TTL,
        MAX_LOGIN_ATTEMPTS,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("AuthSecurityService 解除登录锁定", () => {
  it("应清理账号维度与该用户名的所有 IP 计数，不影响其他用户", async () => {
    const { redis, store } = createRedisMock();
    store.set("auth:fail:account:admin", "100");
    store.set("auth:fail:admin:1.2.3.4", "10");
    store.set("auth:fail:admin:5.6.7.8", "3");
    store.set("auth:fail:admin2:1.2.3.4", "10");
    const service = new AuthSecurityService(redis as any);

    const cleared = await service.unlockAccount(" Admin ");

    expect(cleared).toBeGreaterThanOrEqual(3);
    expect(store.has("auth:fail:account:admin")).toBe(false);
    expect(store.has("auth:fail:admin:1.2.3.4")).toBe(false);
    expect(store.has("auth:fail:admin:5.6.7.8")).toBe(false);
    // 其他用户不受影响
    expect(store.get("auth:fail:admin2:1.2.3.4")).toBe("10");
  });

  it("用户名为空时应直接返回 0", async () => {
    const { redis } = createRedisMock();
    const service = new AuthSecurityService(redis as any);
    await expect(service.unlockAccount("   ")).resolves.toBe(0);
  });

  it("用户名含 Redis glob 字符时应转义匹配模式", async () => {
    const scanStream = vi.fn(() =>
      (async function* () {
        yield [];
      })(),
    );
    const redis = {
      getClient: () => ({ scanStream, del: vi.fn() }),
    };
    const service = new AuthSecurityService(redis as any);

    await service.unlockAccount("a*b?[c]\\d");

    expect(scanStream).toHaveBeenCalledWith({
      match: "auth:fail:a\\*b\\?\\[c\\]\\\\d:*",
      count: 100,
    });
  });
});
