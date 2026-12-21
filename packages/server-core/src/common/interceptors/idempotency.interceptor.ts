/**
 * @file 创建类接口幂等键拦截器
 *
 * 仅对标记了 `@Idempotent()` 且携带合法 `Idempotency-Key` 的请求生效：
 * 1. 以「用户 + 方法 + 路径 + key」哈希作为 Redis key，原子抢占处理中占位；
 * 2. 首次请求成功后将状态码与响应体（BigInt 转字符串）以 24h TTL 写入 Redis；
 * 3. 相同 key + 相同请求体（对键顺序做规范化）的重复/并发请求等待并重放首次响应；
 * 4. 相同 key 但请求体不同返回 409；处理失败释放占位，允许携带同一 key 重试；
 * 5. Redis 不可用时降级为直接执行业务（仍由数据库唯一约束兜底），不阻断业务。
 *
 * 拦截器位于 ResponseTransformInterceptor 之后、OperationLogInterceptor 之前：
 * 缓存的是控制器原始返回值（由外层统一包装），重放不会再次写操作日志。
 */

import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { createHash, randomUUID } from "node:crypto";
import type { Response } from "express";
import {
  catchError,
  defer,
  from,
  map,
  mergeAll,
  mergeMap,
  Observable,
  of,
  throwError,
} from "rxjs";
import { ERROR_CODES, REDIS_KEYS } from "@uniplate/contracts";

import { RedisService } from "../../infrastructure/redis/redis.service";
import { RedisDegradedLogger } from "../../infrastructure/redis/redis-degraded-logger";
import { IDEMPOTENCY_METADATA_KEY } from "../decorators/idempotency.decorator";
import type { AuthenticatedRequest } from "../types/authenticated-request";

/** 完成响应缓存时长：24 小时（秒） */
export const IDEMPOTENCY_RESULT_TTL_SECONDS = 24 * 60 * 60;

/** 等待同一 key 在途请求完成的最长时间（毫秒） */
export const IDEMPOTENCY_WAIT_TIMEOUT_MS = 10_000;

/** 轮询在途记录的间隔（毫秒） */
export const IDEMPOTENCY_POLL_INTERVAL_MS = 25;

/** 1-128 个可见 ASCII 字符（不含空格与控制字符） */
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;

/** 处理中占位上限（秒），防止请求超时被调大后占位提前过期 */
const MAX_PROCESSING_TTL_SECONDS = 660;

/**
 * 计算处理中占位记录 TTL（秒）
 *
 * 默认请求超时为 30s，占位 TTL 取 `请求超时 + 30s` 且不小于 60s：
 * 首个请求仍在处理时占位不会被第二个请求抢走；进程崩溃后最多等待该 TTL 才能重试。
 *
 * @param requestTimeoutMs - 请求处理超时（毫秒）；非正数或非有限值按默认 30s
 * @returns 占位 TTL 秒数（60-660）
 */
export function resolveIdempotencyProcessingTtlSeconds(
  requestTimeoutMs: number = Number(
    process.env["REQUEST_TIMEOUT_MS"] ?? 30_000,
  ),
): number {
  const timeoutSeconds =
    Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
      ? Math.ceil(requestTimeoutMs / 1000)
      : 30;
  return Math.min(
    MAX_PROCESSING_TTL_SECONDS,
    Math.max(60, timeoutSeconds + 30),
  );
}

/** 处理中占位记录 */
interface ProcessingRecord {
  state: "processing";
  token: string;
  requestHash: string;
}

/** 已完成响应记录 */
interface CompletedRecord {
  state: "completed";
  requestHash: string;
  statusCode: number;
  body: unknown;
}

type IdempotencyRecord = ProcessingRecord | CompletedRecord;

/** 计算 SHA-256 十六进制摘要 */
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * 规范化 JSON 值：对象键按字典序排序，数组保持顺序
 *
 * 同一请求体即使客户端键顺序不同也得到相同指纹，不会误判为不同请求。
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalize(record[key]);
    }
    return sorted;
  }
  return value;
}

/** 将控制器返回值转为可 JSON 缓存的副本（BigInt → 字符串） */
function serializeBody(value: unknown): unknown {
  const text = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
  return text === undefined ? null : (JSON.parse(text) as unknown);
}

/** 解析并校验 Redis 中保存的幂等记录；损坏/结构不符返回 null */
function parseRecord(raw: string): IdempotencyRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record["state"] === "processing") {
    return typeof record["token"] === "string" &&
      typeof record["requestHash"] === "string"
      ? {
          state: "processing",
          token: record["token"],
          requestHash: record["requestHash"],
        }
      : null;
  }
  if (record["state"] === "completed") {
    const statusCode = record["statusCode"];
    if (
      typeof record["requestHash"] !== "string" ||
      typeof statusCode !== "number" ||
      !Number.isInteger(statusCode) ||
      statusCode < 200 ||
      statusCode >= 300 ||
      !("body" in record)
    ) {
      return null;
    }
    return {
      state: "completed",
      requestHash: record["requestHash"],
      statusCode,
      body: record["body"],
    };
  }
  return null;
}

/** 等待指定毫秒（轮询在途请求完成） */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  /** Redis 故障期间的降级日志节流器 */
  private readonly redisLog = new RedisDegradedLogger(this.logger);

  /**
   * @param reflector - 读取 `@Idempotent()` 元数据
   * @param redis - Redis 服务；仅控制器契约测试等未导入基础设施的模块中缺省
   */
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly redis?: RedisService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const enabled = this.reflector.getAllAndOverride<boolean>(
      IDEMPOTENCY_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!enabled || !this.redis) return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const rawHeader: unknown = request.headers["idempotency-key"];
    // 未携带请求头：保持原有行为，不访问 Redis
    if (rawHeader === undefined) return next.handle();
    if (
      typeof rawHeader !== "string" ||
      !IDEMPOTENCY_KEY_PATTERN.test(rawHeader)
    ) {
      return throwError(
        () =>
          new BadRequestException({
            code: ERROR_CODES.BAD_REQUEST,
            message: "Idempotency-Key 格式无效：需为 1-128 个可见 ASCII 字符",
          }),
      );
    }

    const redis = this.redis;
    const response = http.getResponse<Response>();
    const path = request.originalUrl.split("?")[0] ?? "";
    const scope = `${request.user?.id ?? "anonymous"}\n${request.method.toUpperCase()}\n${path}`;
    const redisKey = `${REDIS_KEYS.IDEMPOTENCY}${sha256(scope)}:${sha256(rawHeader)}`;
    const requestHash = sha256(
      JSON.stringify(canonicalize(request.body ?? null)) ?? "null",
    );

    // run() 先完成抢占/等待，再返回真正订阅下游的 Observable
    return defer(() =>
      from(this.run(next, redis, redisKey, requestHash, response)),
    ).pipe(mergeAll());
  }

  /**
   * 抢占/等待/重放，再包装下游执行与结果保存
   *
   * @returns 下游响应流；命中完成记录时直接返回重放数据
   */
  private async run(
    next: CallHandler,
    redis: RedisService,
    redisKey: string,
    requestHash: string,
    response: Response,
  ): Promise<Observable<unknown>> {
    const processingRaw = JSON.stringify({
      state: "processing",
      token: randomUUID(),
      requestHash,
    } satisfies ProcessingRecord);
    const deadline = Date.now() + IDEMPOTENCY_WAIT_TIMEOUT_MS;

    for (;;) {
      let claimed: boolean;
      try {
        claimed = await redis.setIfAbsent(
          redisKey,
          processingRaw,
          resolveIdempotencyProcessingTtlSeconds(),
        );
        this.redisLog.success();
      } catch (error) {
        this.redisLog.failure(
          "幂等键抢占失败（Redis 不可用），降级为无幂等执行",
          error,
        );
        return next.handle();
      }
      if (claimed) break;

      let existingRaw: string | null;
      try {
        existingRaw = await redis.get(redisKey);
        this.redisLog.success();
      } catch (error) {
        this.redisLog.failure(
          "幂等键读取失败（Redis 不可用），降级为无幂等执行",
          error,
        );
        return next.handle();
      }
      // 占位恰好过期/被失败请求释放：重新尝试抢占
      if (existingRaw === null) continue;

      const existing = parseRecord(existingRaw);
      if (!existing) {
        this.logger.warn("幂等键记录损坏，拒绝重放未知响应");
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: "幂等键状态异常，请更换 Idempotency-Key 后重试",
        });
      }
      if (existing.requestHash !== requestHash) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: "Idempotency-Key 已用于不同的请求",
        });
      }
      if (existing.state === "completed") {
        response.status(existing.statusCode);
        return of(existing.body);
      }
      if (Date.now() >= deadline) {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: "相同 Idempotency-Key 的请求正在处理中，请稍后重试",
        });
      }
      await sleep(IDEMPOTENCY_POLL_INTERVAL_MS);
    }

    // Nest 在进入拦截器链前已按路由设置状态码（POST 默认 201，@HttpCode 可覆盖）
    const statusCode = response.statusCode;
    return next.handle().pipe(
      mergeMap((data: unknown) =>
        from(
          this.complete(
            redis,
            redisKey,
            processingRaw,
            requestHash,
            statusCode,
            data,
          ),
        ).pipe(map(() => data)),
      ),
      catchError((error: unknown) =>
        from(this.release(redis, redisKey, processingRaw)).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
    );
  }

  /**
   * 将成功响应写入完成记录（24h TTL），仅当仍持有原占位时生效
   *
   * 写入失败不抛出：业务已成功，本次响应正常返回；尝试释放占位避免阻塞重试。
   */
  private async complete(
    redis: RedisService,
    redisKey: string,
    processingRaw: string,
    requestHash: string,
    statusCode: number,
    data: unknown,
  ): Promise<void> {
    try {
      const completedRaw = JSON.stringify({
        state: "completed",
        requestHash,
        statusCode,
        body: serializeBody(data),
      } satisfies CompletedRecord);
      const stored = await redis.compareAndSet(
        redisKey,
        processingRaw,
        completedRaw,
        IDEMPOTENCY_RESULT_TTL_SECONDS,
      );
      if (stored) {
        this.redisLog.success();
      } else {
        this.logger.warn("幂等完成记录写入被跳过：在途占位已失效");
      }
    } catch (error) {
      this.redisLog.failure("幂等完成记录写入失败，本次响应仍正常返回", error);
      await this.release(redis, redisKey, processingRaw);
    }
  }

  /** 下游失败时释放自己持有的占位（值不一致说明已被他人接管，不删除） */
  private async release(
    redis: RedisService,
    redisKey: string,
    processingRaw: string,
  ): Promise<void> {
    try {
      await redis.compareAndDelete(redisKey, processingRaw);
      this.redisLog.success();
    } catch (error) {
      this.redisLog.failure("幂等占位释放失败，将在 TTL 后自动过期", error);
    }
  }
}
