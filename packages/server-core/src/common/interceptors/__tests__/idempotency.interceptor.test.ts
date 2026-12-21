/**
 * @file 幂等键拦截器单元测试
 *
 * 使用内存版 RedisService 覆盖去重、响应重放、请求指纹冲突、
 * 并发等待、失败释放与 Redis 故障降级，不依赖真实 Redis。
 */

import {
  BadRequestException,
  ConflictException,
  type CallHandler,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  firstValueFrom,
  lastValueFrom,
  of,
  Subject,
  throwError,
} from "rxjs";

import type { RedisService } from "../../../infrastructure/redis/redis.service";
import {
  IDEMPOTENCY_METADATA_KEY,
  Idempotent,
} from "../../decorators/idempotency.decorator";
import {
  IdempotencyInterceptor,
  IDEMPOTENCY_RESULT_TTL_SECONDS,
  resolveIdempotencyProcessingTtlSeconds,
} from "../idempotency.interceptor";

/** 只实现幂等流程用到的原子命令 */
class FakeRedis {
  readonly entries = new Map<string, { value: string; ttl: number }>();

  setIfAbsent = vi.fn(async (key: string, value: string, ttl: number) => {
    if (this.entries.has(key)) return false;
    this.entries.set(key, { value, ttl });
    return true;
  });

  get = vi.fn(async (key: string) => this.entries.get(key)?.value ?? null);

  compareAndSet = vi.fn(
    async (key: string, expected: string, value: string, ttl: number) => {
      const current = this.entries.get(key);
      if (!current || current.value !== expected) return false;
      this.entries.set(key, { value, ttl });
      return true;
    },
  );

  compareAndDelete = vi.fn(async (key: string, expected: string) => {
    const current = this.entries.get(key);
    if (!current || current.value !== expected) return false;
    this.entries.delete(key);
    return true;
  });
}

interface InvocationOptions {
  header?: string | string[];
  body?: unknown;
  userId?: string;
  url?: string;
  statusCode?: number;
  decorated?: boolean;
}

/** 构造最小 ExecutionContext 与可断言的响应对象 */
function createInvocation(options: InvocationOptions = {}) {
  const headers: Record<string, unknown> = {};
  if (options.header !== undefined) {
    headers["idempotency-key"] = options.header;
  }
  const request = {
    headers,
    body: options.body ?? { username: "demo" },
    method: "POST",
    originalUrl: options.url ?? "/sys-users",
    user: { id: options.userId ?? "1" },
  };
  const response = {
    statusCode: options.statusCode ?? 201,
    status: vi.fn(),
    setHeader: vi.fn(),
  };
  const handler = () => undefined;
  if (options.decorated !== false) {
    Reflect.defineMetadata(IDEMPOTENCY_METADATA_KEY, true, handler);
  }
  const context = {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, request, response };
}

function handlerOf(data: unknown, onCall?: () => void): CallHandler {
  return {
    handle: () => {
      onCall?.();
      return of(data);
    },
  };
}

function createInterceptor(redis: FakeRedis = new FakeRedis()) {
  return {
    redis,
    interceptor: new IdempotencyInterceptor(
      new Reflector(),
      redis as unknown as RedisService,
    ),
  };
}

describe("Idempotent 装饰器", () => {
  it("应写入幂等元数据供拦截器识别", () => {
    class DemoController {
      @Idempotent()
      create() {
        return undefined;
      }
    }

    expect(
      Reflect.getMetadata(
        IDEMPOTENCY_METADATA_KEY,
        DemoController.prototype.create,
      ),
    ).toBe(true);
  });
});

describe("IdempotencyInterceptor", () => {
  it("未标记 @Idempotent 的路由即使带 key 也直接放行", async () => {
    const { redis, interceptor } = createInterceptor();
    const invocation = createInvocation({ header: "key-1", decorated: false });
    let calls = 0;

    const result = await firstValueFrom(
      interceptor.intercept(
        invocation.context,
        handlerOf({ ok: true }, () => {
          calls += 1;
        }),
      ),
    );

    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
    expect(redis.setIfAbsent).not.toHaveBeenCalled();
  });

  it("未提供 Idempotency-Key 时行为不变且不访问 Redis", async () => {
    const { redis, interceptor } = createInterceptor();
    const invocation = createInvocation();
    let calls = 0;

    const result = await firstValueFrom(
      interceptor.intercept(
        invocation.context,
        handlerOf({ ok: true }, () => {
          calls += 1;
        }),
      ),
    );

    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
    expect(redis.setIfAbsent).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it("未注入 RedisService（控制器契约测试）时直接放行", async () => {
    const interceptor = new IdempotencyInterceptor(new Reflector());
    const invocation = createInvocation({ header: "key-1" });

    const result = await firstValueFrom(
      interceptor.intercept(invocation.context, handlerOf({ ok: true })),
    );

    expect(result).toEqual({ ok: true });
  });

  it.each(["", "has space", "a".repeat(129), ["key-1", "key-2"]])(
    "非法 Idempotency-Key 应返回 400：%s",
    async (header) => {
      const { redis, interceptor } = createInterceptor();
      const invocation = createInvocation({ header });
      let calls = 0;

      await expect(
        firstValueFrom(
          interceptor.intercept(
            invocation.context,
            handlerOf({ ok: true }, () => {
              calls += 1;
            }),
          ),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(calls).toBe(0);
      expect(redis.setIfAbsent).not.toHaveBeenCalled();
    },
  );

  it("首次请求成功后应以 24h TTL 保存完成响应（BigInt 转字符串）", async () => {
    const { redis, interceptor } = createInterceptor();
    const invocation = createInvocation({ header: "key-1" });
    const created = { userId: BigInt(99), username: "demo" };

    const result = await firstValueFrom(
      interceptor.intercept(invocation.context, handlerOf(created)),
    );

    expect(result).toBe(created);
    expect(redis.compareAndSet).toHaveBeenCalledWith(
      expect.stringMatching(/^idem:/),
      expect.stringContaining('"state":"processing"'),
      expect.stringContaining('"state":"completed"'),
      IDEMPOTENCY_RESULT_TTL_SECONDS,
    );
    expect(IDEMPOTENCY_RESULT_TTL_SECONDS).toBe(86_400);
    const [entry] = [...redis.entries.values()];
    expect(entry?.ttl).toBe(86_400);
    expect(JSON.parse(entry?.value ?? "{}")).toMatchObject({
      state: "completed",
      statusCode: 201,
      body: { userId: "99", username: "demo" },
    });
  });

  it("同一 key 重复相同 POST 应返回首次响应且只执行一次 handler", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-1" });
    const second = createInvocation({ header: "key-1" });
    let calls = 0;
    const handler = handlerOf({ userId: "99" }, () => {
      calls += 1;
    });

    const firstResult = await firstValueFrom(
      interceptor.intercept(first.context, handler),
    );
    const secondResult = await firstValueFrom(
      interceptor.intercept(second.context, handler),
    );

    expect(firstResult).toEqual({ userId: "99" });
    expect(secondResult).toEqual({ userId: "99" });
    expect(calls).toBe(1);
    expect(second.response.status).toHaveBeenCalledWith(201);
    expect(redis.compareAndSet).toHaveBeenCalledTimes(1);
  });

  it("请求体键顺序不同但内容一致时应命中同一幂等记录", async () => {
    const { interceptor } = createInterceptor();
    const first = createInvocation({
      header: "key-order",
      body: { a: 1, b: { c: 2, d: 3 } },
    });
    const second = createInvocation({
      header: "key-order",
      body: { b: { d: 3, c: 2 }, a: 1 },
    });
    let calls = 0;
    const handler = handlerOf({ ok: true }, () => {
      calls += 1;
    });

    await firstValueFrom(interceptor.intercept(first.context, handler));
    const replayed = await firstValueFrom(
      interceptor.intercept(second.context, handler),
    );

    expect(replayed).toEqual({ ok: true });
    expect(calls).toBe(1);
  });

  it("同一 key 用于不同请求体应返回 409 冲突", async () => {
    const { interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-1", body: { name: "a" } });
    const second = createInvocation({ header: "key-1", body: { name: "b" } });
    let calls = 0;

    await firstValueFrom(
      interceptor.intercept(
        first.context,
        handlerOf({ ok: true }, () => {
          calls += 1;
        }),
      ),
    );

    await expect(
      firstValueFrom(
        interceptor.intercept(second.context, handlerOf({ ok: true })),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(calls).toBe(1);
  });

  it("不同用户的相同 key 互不复用响应", async () => {
    const { interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-1", userId: "1" });
    const second = createInvocation({ header: "key-1", userId: "2" });
    let calls = 0;

    await firstValueFrom(
      interceptor.intercept(
        first.context,
        handlerOf({ userId: "1" }, () => {
          calls += 1;
        }),
      ),
    );
    const secondResult = await firstValueFrom(
      interceptor.intercept(
        second.context,
        handlerOf({ userId: "2" }, () => {
          calls += 1;
        }),
      ),
    );

    expect(secondResult).toEqual({ userId: "2" });
    expect(calls).toBe(2);
  });

  it("不同路径的相同 key 互不复用响应", async () => {
    const { interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-1", url: "/sys-users" });
    const second = createInvocation({ header: "key-1", url: "/sys-roles" });
    let calls = 0;

    await firstValueFrom(
      interceptor.intercept(
        first.context,
        handlerOf({ kind: "user" }, () => {
          calls += 1;
        }),
      ),
    );
    const secondResult = await firstValueFrom(
      interceptor.intercept(
        second.context,
        handlerOf({ kind: "role" }, () => {
          calls += 1;
        }),
      ),
    );

    expect(secondResult).toEqual({ kind: "role" });
    expect(calls).toBe(2);
  });

  it("下游处理失败应释放抢占并向上传播错误，重试可再次执行", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-1" });
    const retry = createInvocation({ header: "key-1" });
    const failure = new Error("创建失败");

    await expect(
      firstValueFrom(
        interceptor.intercept(first.context, {
          handle: () => throwError(() => failure),
        }),
      ),
    ).rejects.toBe(failure);
    expect(redis.entries.size).toBe(0);
    expect(redis.compareAndDelete).toHaveBeenCalledTimes(1);

    const result = await firstValueFrom(
      interceptor.intercept(retry.context, handlerOf({ ok: true })),
    );
    expect(result).toEqual({ ok: true });
    expect(redis.setIfAbsent).toHaveBeenCalledTimes(2);
  });

  it("并发重复请求应等待首个完成并重放同一响应", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-concurrent" });
    const second = createInvocation({ header: "key-concurrent" });
    const pending = new Subject<unknown>();
    let secondCalls = 0;

    const firstResult = lastValueFrom(
      interceptor.intercept(first.context, {
        handle: () => pending,
      }),
    );
    await vi.waitFor(() => {
      expect(redis.setIfAbsent).toHaveBeenCalledTimes(1);
    });

    const secondResult = lastValueFrom(
      interceptor.intercept(
        second.context,
        handlerOf({ ok: "duplicate" }, () => {
          secondCalls += 1;
        }),
      ),
    );
    await Promise.resolve();
    expect(secondCalls).toBe(0);

    pending.next({ userId: "99" });
    pending.complete();

    await expect(firstResult).resolves.toEqual({ userId: "99" });
    await expect(secondResult).resolves.toEqual({ userId: "99" });
    expect(secondCalls).toBe(0);
    expect(second.response.status).toHaveBeenCalledWith(201);
  });

  it("等待处理中请求超过上限时应返回 409", async () => {
    vi.useFakeTimers();
    try {
      const { interceptor } = createInterceptor();
      const first = createInvocation({ header: "key-wait" });
      const second = createInvocation({ header: "key-wait" });
      const pending = new Subject<unknown>();

      const firstResult = lastValueFrom(
        interceptor.intercept(first.context, {
          handle: () => pending,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);

      const rejection = lastValueFrom(
        interceptor.intercept(second.context, handlerOf({ ok: true })),
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(10_025);

      const error = await rejection;
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getStatus()).toBe(409);

      pending.next({ ok: true });
      pending.complete();
      await expect(firstResult).resolves.toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("处理中记录缺失（已过期/被释放）时应重新抢占", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-gone" });
    const second = createInvocation({ header: "key-gone" });
    const firstPending = new Subject<unknown>();
    const firstResult = lastValueFrom(
      interceptor.intercept(first.context, {
        handle: () => firstPending,
      }),
    );
    await vi.waitFor(() => {
      expect(redis.setIfAbsent).toHaveBeenCalledTimes(1);
    });
    const [key] = redis.setIfAbsent.mock.calls[0]!;

    // 模拟首个请求处理中记录过期：第二个请求重新抢占并完成
    redis.entries.delete(key);
    const secondResultPromise = lastValueFrom(
      interceptor.intercept(second.context, handlerOf({ ok: "second" })),
    );
    await expect(secondResultPromise).resolves.toEqual({ ok: "second" });

    firstPending.error(new Error("晚到的失败"));
    await expect(firstResult).rejects.toThrow("晚到的失败");
    // 首个请求释放时不能删除第二个请求的新完成记录
    expect(JSON.parse(redis.entries.get(key)?.value ?? "{}")).toMatchObject({
      state: "completed",
      body: { ok: "second" },
    });
  });

  it("Redis 抢占失败时应降级为直接执行业务且不影响返回", async () => {
    const { redis, interceptor } = createInterceptor();
    redis.setIfAbsent.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const invocation = createInvocation({ header: "key-1" });
    let calls = 0;

    const result = await firstValueFrom(
      interceptor.intercept(
        invocation.context,
        handlerOf({ ok: true }, () => {
          calls += 1;
        }),
      ),
    );

    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
  });

  it("Redis 读取失败时应降级为直接执行业务", async () => {
    const { redis, interceptor } = createInterceptor();
    redis.setIfAbsent.mockResolvedValueOnce(false);
    redis.get.mockRejectedValueOnce(new Error("redis down"));
    const invocation = createInvocation({ header: "key-1" });

    const result = await firstValueFrom(
      interceptor.intercept(invocation.context, handlerOf({ ok: true })),
    );

    expect(result).toEqual({ ok: true });
  });

  it("响应缓存写入失败时仍应返回业务结果并尝试释放记录", async () => {
    const { redis, interceptor } = createInterceptor();
    redis.compareAndSet.mockRejectedValueOnce(new Error("redis down"));
    const invocation = createInvocation({ header: "key-1" });

    const result = await firstValueFrom(
      interceptor.intercept(invocation.context, handlerOf({ ok: true })),
    );

    expect(result).toEqual({ ok: true });
    expect(redis.compareAndDelete).toHaveBeenCalledTimes(1);
  });

  it("处理中记录被其他请求替换时不应覆盖其结果", async () => {
    const { redis, interceptor } = createInterceptor();
    redis.compareAndSet.mockResolvedValueOnce(false);
    const invocation = createInvocation({ header: "key-1" });

    const result = await firstValueFrom(
      interceptor.intercept(invocation.context, handlerOf({ ok: true })),
    );

    expect(result).toEqual({ ok: true });
  });

  it("已完成记录损坏时应返回 409 而不是重放未知内容", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-corrupt" });
    const second = createInvocation({ header: "key-corrupt" });
    await firstValueFrom(
      interceptor.intercept(first.context, handlerOf({ ok: true })),
    );
    const [key] = redis.setIfAbsent.mock.calls[0]!;
    redis.entries.set(key, { value: "{not-json", ttl: 60 });

    await expect(
      firstValueFrom(
        interceptor.intercept(second.context, handlerOf({ ok: true })),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("已完成记录缺少响应体或状态码异常时按损坏处理", async () => {
    const { redis, interceptor } = createInterceptor();
    const first = createInvocation({ header: "key-corrupt-shape" });
    const second = createInvocation({ header: "key-corrupt-shape" });
    await firstValueFrom(
      interceptor.intercept(first.context, handlerOf({ ok: true })),
    );
    const [key] = redis.setIfAbsent.mock.calls[0]!;
    redis.entries.set(key, {
      value: JSON.stringify({ state: "completed" }),
      ttl: 60,
    });

    await expect(
      firstValueFrom(
        interceptor.intercept(second.context, handlerOf({ ok: true })),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("处理中 TTL 应覆盖请求超时并保留 30s 缓冲", () => {
    expect(resolveIdempotencyProcessingTtlSeconds()).toBeGreaterThanOrEqual(60);
    expect(resolveIdempotencyProcessingTtlSeconds(30_000)).toBe(60);
    expect(resolveIdempotencyProcessingTtlSeconds(120_000)).toBe(150);
    expect(resolveIdempotencyProcessingTtlSeconds(0)).toBe(60);
    expect(resolveIdempotencyProcessingTtlSeconds(Number.NaN)).toBe(60);
    expect(resolveIdempotencyProcessingTtlSeconds(3_600_000)).toBe(660);
  });
});
