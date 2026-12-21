/**
 * @file 幂等键装饰器
 *
 * 用于标记创建类接口支持可选的 `Idempotency-Key` 请求头：
 * - 写入元数据供 `IdempotencyInterceptor` 识别（未标记的接口完全不受影响）；
 * - 同时声明 OpenAPI 可选请求头参数，避免行为与文档漂移。
 */

import { applyDecorators, SetMetadata } from "@nestjs/common";
import { ApiHeader } from "@nestjs/swagger";

/** 幂等元数据键（供拦截器读取） */
export const IDEMPOTENCY_METADATA_KEY = "uniplate:idempotency";

/** 幂等键请求头名称 */
export const IDEMPOTENCY_HEADER = "Idempotency-Key";

/**
 * 标记创建类接口支持可选 Idempotency-Key
 *
 * 仅在请求携带合法 `Idempotency-Key` 时启用 Redis 去重与响应重放；
 * 不带该请求头时接口行为与未标记完全一致。
 *
 * @returns 组合后的方法装饰器（元数据 + OpenAPI 请求头声明）
 */
export function Idempotent() {
  return applyDecorators(
    SetMetadata(IDEMPOTENCY_METADATA_KEY, true),
    ApiHeader({
      name: IDEMPOTENCY_HEADER,
      required: false,
      description:
        "可选幂等键（1-128 个可见 ASCII 字符）。同一用户在同一路径下用相同 key 与相同请求体重复 POST 时，24 小时内返回首次成功响应且不重复写入；复用同一 key 但请求体不同返回 409。",
      schema: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        pattern: "^[\\x21-\\x7E]{1,128}$",
      },
    }),
  );
}
