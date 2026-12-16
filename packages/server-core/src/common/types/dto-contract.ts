/**
 * @file 响应 DTO 契约类型工具
 *
 * 用于在编译期校验「service 实际返回的 Prisma 行」与「Swagger 响应 DTO」
 * 是否一致。HTTP 响应会经过 ResponseTransformInterceptor 与 JSON 序列化：
 * bigint 转字符串、Date 转 ISO 字符串，因此比较前先做 {@link Serialized} 映射。
 *
 * 这些类型只在编译期存在，不产生任何运行时代码。
 */

/** 编译期断言：条件必须为 true，否则 tsc 报错 */
export type Expect<T extends true> = T;

/** 严格类型相等（可区分 any，且不受联合类型书写顺序影响） */
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/**
 * JSON 序列化后的类型
 *
 * 与 ResponseTransformInterceptor + JSON.stringify 的行为对齐：
 * - bigint → string
 * - Date → ISO string
 * - 数组/对象递归处理，保留 null 与可选修饰符
 *
 * @example
 * type Wire = Serialized<{ id: bigint; at: Date; remark: string | null }>;
 * // { id: string; at: string; remark: string | null }
 */
export type Serialized<T> = T extends bigint
  ? string
  : T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Serialized<U>[]
      : T extends object
        ? { [K in keyof T]: Serialized<T[K]> }
        : T;

/**
 * 响应契约：DTO 与实际返回值的字段集必须完全一致，
 * 且序列化后的实际值必须可赋值给 DTO。
 *
 * 字段集比较能抓住「DTO 声明了实际不存在的字段」和「实际多出未声明字段」；
 * 赋值比较能抓住 string/number/boolean、可空性与嵌套结构不一致。
 *
 * @example
 * type _Check = Expect<DtoConforms<PrismaRow, ResponseDto>>;
 */
export type DtoConforms<TActual, TDto> =
  Equal<keyof TActual, keyof TDto> extends true
    ? Serialized<TActual> extends TDto
      ? true
      : false
    : false;
